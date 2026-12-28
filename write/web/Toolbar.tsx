import type { BlockNoteEditor } from "@blocknote/core";
import { useMenuInWindow } from "./TopMenu.js";
import {
  BasicTextStyleButton,
  ColorStyleButton,
  TableCellMergeButton,
  TextAlignButton,
  BlockTypeSelect,
  CreateLinkButton,
  FileCaptionButton,
  FileDeleteButton,
  FileDownloadButton,
  FileReplaceButton,
  FloatingComposer,
  FormattingToolbar,
  FormattingToolbarController,
  blockTypeSelectItems,
  useBlockNoteEditor,
} from "@blocknote/react";
import { useEffect, useRef, useState } from "react";
import { Icon, type IconName } from "./icons.js";
import { insertFootnote } from "./Footnotes.js";
import { searchTaggable, type Taggable } from "./people.js";
import { LOCALE, tr } from "./lang.js";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Editor = BlockNoteEditor<any, any, any>;
export type Mode = "edit" | "suggest" | "comment";

/** The three modes: icons only, the name and what it does show on hover. */
const MODES: { id: Mode; label: string; tip: string; icon: IconName }[] = [
  { id: "edit", label: tr("Écrire"), tip: tr("Écrire : tes modifications changent le texte tout de suite"), icon: "pen" },
  { id: "suggest", label: tr("Suggérer"), tip: tr("Suggérer : tes modifications restent à accepter"), icon: "suggest" },
  { id: "comment", label: tr("Commenter"), tip: tr("Commenter : le texte ne bouge pas, tu laisses des notes"), icon: "cmt" },
];

interface Choice {
  id: string;
  label: string;
  icon: IconName;
  hint?: string;
}

const STYLES: (Choice & { type: string; level?: number })[] = [
  { id: "p", label: tr("Texte"), icon: "text", type: "paragraph", hint: "Ctrl+Alt+0" },
  { id: "h1", label: tr("Titre 1"), icon: "h1", type: "heading", level: 1, hint: "Ctrl+Alt+1" },
  { id: "h2", label: tr("Titre 2"), icon: "h2", type: "heading", level: 2, hint: "Ctrl+Alt+2" },
  { id: "h3", label: tr("Titre 3"), icon: "h3", type: "heading", level: 3, hint: "Ctrl+Alt+3" },
  { id: "quote", label: tr("Citation"), icon: "quote", type: "quote", hint: tr("> espace") },
  { id: "code", label: tr("Bloc de code"), icon: "code", type: "codeBlock", hint: "```" },
];

const LISTS: (Choice & { type: string })[] = [
  { id: "ul", label: tr("Liste à puces"), icon: "list", type: "bulletListItem", hint: tr("- espace") },
  { id: "ol", label: tr("Liste numérotée"), icon: "ol", type: "numberedListItem", hint: tr("1. espace") },
  { id: "todo", label: tr("Cases à cocher"), icon: "todo", type: "checkListItem", hint: tr("[] espace") },
];

const MEDIA: Choice[] = [
  { id: "image", label: tr("Image…"), icon: "image" },
  { id: "video", label: tr("Vidéo…"), icon: "play" },
  { id: "audio", label: tr("Son…"), icon: "play" },
  { id: "file", label: tr("Fichier…"), icon: "download" },
];

const INSERTS: Choice[] = [
  { id: "quote", label: tr("Citation"), icon: "quote" },
  { id: "codeBlock", label: tr("Bloc de code"), icon: "code" },
  { id: "divider", label: tr("Séparateur"), icon: "minus" },
  { id: "toggleListItem", label: tr("Liste dépliable"), icon: "chevDown" },
  { id: "date", label: tr("Date"), icon: "clock" },
  { id: "footnote", label: tr("Note de bas de page"), icon: "footnote" },
  { id: "mention", label: tr("Lien vers une page"), icon: "link", hint: "@" },
];

function styleOf(editor: Editor) {
  const block = editor.getTextCursorPosition().block;
  const style = STYLES.find((s) => s.type === block.type && (s.level === undefined || s.level === block.props?.level));
  const list = LISTS.find((l) => l.type === block.type);
  return { style: style ?? STYLES[0]!, list };
}

/** A button that opens a small menu above it. */
export function Dropdown({
  icon,
  label,
  title,
  choices,
  active,
  onPick,
  header,
  onOpen,
}: {
  header?: string;
  onOpen?: () => void;
  icon: IconName;
  label?: string;
  title: string;
  choices: Choice[];
  active?: string;
  onPick: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  useMenuInWindow(open, ref, menu);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !ref.current?.contains(e.target as Node)) setOpen(false);
    };
    addEventListener("mousedown", close);
    addEventListener("keydown", close);
    return () => {
      removeEventListener("mousedown", close);
      removeEventListener("keydown", close);
    };
  }, [open]);
  return (
    <div className="dw-dd" ref={ref}>
      <button className={`dw-tb ${open ? "is-open" : ""}`} onClick={() => (!open && onOpen?.(), setOpen(!open))} data-tip={open ? undefined : title} aria-label={title} type="button">
        <Icon name={icon} />
        {label && <span className="dw-tb__label">{label}</span>}
        <span className="dw-tb__chev">
          <Icon name="chevDown" size={12} />
        </span>
      </button>
      {open && (
        <div className="dw-menu" role="menu" ref={menu}>
          {header && <div className="dw-menu__head">{header}</div>}
          {choices.map((c) => (
            <button
              key={c.id}
              className={`dw-menu__it ${c.id === active ? "is-on" : ""}`}
              onClick={() => (setOpen(false), onPick(c.id))}
              role="menuitem"
              type="button"
            >
              <Icon name={c.icon} />
              <span>{c.label}</span>
              {c.hint && <kbd>{c.hint}</kbd>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** Counts the words of the text itself (not the placeholder or the footnote markers). */
function countWords(editor: Editor) {
  const parts: string[] = [];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const walk = (blocks: any[]) => {
    for (const b of blocks) {
      const content = b.content?.type === "tableContent" ? b.content.rows.flatMap((r: { cells: unknown[] }) => r.cells.flatMap((c) => (Array.isArray(c) ? c : ((c as { content?: unknown[] }).content ?? [])))) : b.content;
      if (Array.isArray(content)) for (const c of content) parts.push(c.text ?? c.props?.title ?? (Array.isArray(c.content) ? c.content.map((x: { text?: string }) => x.text ?? "").join("") : ""));
      parts.push("\n");
      walk(b.children ?? []);
    }
  };
  walk(editor.document);
  const text = parts.join(" ");
  return { words: (text.match(/\S+/g) ?? []).length, chars: text.replace(/\s/g, "").length };
}

const plural = (n: number, one: string, many: string) => `${n.toLocaleString(LOCALE)} ${n > 1 ? many : one}`;

/** The floating toolbar at the bottom of the page, like Claude's documents. */
export function BottomBar({
  editor,
  mode,
  modes,
  onMode,
  fontLabel,
  onFonts,
  extra,
}: {
  editor: Editor;
  mode: Mode;
  /** The modes this person has the right to. */
  modes: readonly Mode[];
  onMode: (m: Mode) => void;
  fontLabel: string;
  onFonts: () => void;
  /** Shown just before the mode switch (the suggestions menu). */
  extra?: React.ReactNode;
}) {
  const [state, setState] = useState(() => styleOf(editor));
  const [counts, setCounts] = useState({ words: 0, chars: 0 });
  useEffect(() => {
    const update = () => {
      try {
        setState(styleOf(editor));
      } catch {
        /* no selection yet */
      }
    };
    const a = editor.onSelectionChange(update);
    const b = editor.onChange(update);
    return () => {
      a?.();
      b?.();
    };
  }, [editor]);

  const here = () => editor.getTextCursorPosition().block;
  const isEmpty = (block: ReturnType<typeof here>) => block.type === "paragraph" && Array.isArray(block.content) && block.content.length === 0;

  /** Put a new block at the caret: in place of an empty line, or after the current block. */
  const put = (make: Record<string, unknown>, thenParagraph = false) => {
    const block = here();
    let added;
    if (isEmpty(block)) added = editor.updateBlock(block, make as never);
    else added = editor.insertBlocks([make as never], block, "after")[0];
    if (thenParagraph && added) editor.insertBlocks([{ type: "paragraph" } as never], added, "after");
    if (added) editor.setTextCursorPosition(added, "end");
    editor.focus();
  };

  const setType = (type: string, props: Record<string, unknown> = {}) => {
    editor.updateBlock(here(), { type, props } as never);
    editor.focus();
  };

  const insert = (id: string) => {
    if (id === "mention") {
      editor.focus();
      const ext = editor.getExtension("suggestionMenu") as { openSuggestionMenu?: (c: string) => void } | undefined;
      if (ext?.openSuggestionMenu) ext.openSuggestionMenu("@");
      else editor.insertInlineContent("@");
      return;
    }
    if (id === "date") {
      editor.focus();
      editor.insertInlineContent(new Date().toLocaleDateString(LOCALE, { day: "numeric", month: "long", year: "numeric" }) + " ");
      return;
    }
    if (id === "footnote") return insertFootnote(editor);
    if (id === "divider") return put({ type: "divider" }, true);
    put({ type: id });
  };

  const table = () => {
    put({ type: "table", content: { type: "tableContent", rows: [0, 1, 2].map(() => ({ cells: ["", "", ""] })) } }, true);
    // put() leaves the caret at the end, which for a table is the last cell: start in the first one.
    const block = here();
    if (block.type === "table") editor.setTextCursorPosition(block, "start");
  };

  return (
    <div className="dw-tools" role="toolbar" aria-label={tr("Outils")} onMouseDown={(e) => e.preventDefault()}>
      {mode !== "comment" && modes.includes("edit") && (
        <>
          <button className="dw-tb" onClick={table} data-tip={tr("Tableau")} aria-label={tr("Tableau")} type="button">
            <Icon name="sheet" />
          </button>
          <Dropdown icon="image" title={tr("Médias")} choices={MEDIA} onPick={(id) => put({ type: id })} />
          <Dropdown
            icon={state.list?.icon ?? "list"}
            title={tr("Listes")}
            choices={LISTS}
            active={state.list?.id}
            onPick={(id) => setType(LISTS.find((x) => x.id === id)!.type)}
          />
          <Dropdown icon="plus" title={tr("Insérer")} choices={INSERTS} onPick={insert} />
          <Dropdown
            icon="dots"
            title={tr("Plus")}
            onOpen={() => setCounts(countWords(editor))}
            header={tr`${plural(counts.words, "mot", "mots")} sur cette page · ${plural(counts.chars, tr("caractère"), tr("caractères"))}`}
            choices={[
              { id: "font", label: tr("Polices…"), icon: "type", hint: fontLabel },
              { id: "undo", label: tr("Annuler|undo"), icon: "undo", hint: "⌘Z" },
              { id: "redo", label: tr("Rétablir"), icon: "redo", hint: "⇧⌘Z" },
              { id: "keys", label: tr("Raccourcis clavier"), icon: "text", hint: "⌘/" },
            ]}
            onPick={(id) => {
              if (id === "font") onFonts();
              if (id === "undo") editor.undo();
              if (id === "redo") editor.redo();
              if (id === "keys") dispatchEvent(new CustomEvent("dw-shortcuts"));
            }}
          />
          <span className="dw-sep" />
        </>
      )}
      {extra}
      {modes.length === 1 ? <span className="dw-only">{tr("Sélectionne un passage pour le commenter")}</span> : <div className="dw-switch" role="radiogroup" aria-label={tr("Mode")}>
        {MODES.filter((m) => modes.includes(m.id)).map((m) => (
          <button
            key={m.id}
            role="radio"
            aria-checked={mode === m.id}
            aria-label={m.label}
            data-tip={m.tip}
            className={`${mode === m.id ? "is-on" : ""} ${m.id === "suggest" && mode === m.id ? "is-suggest" : ""}`}
            onClick={() => onMode(m.id)}
            type="button"
          >
            <Icon name={m.icon} />
          </button>
        ))}
      </div>}
    </div>
  );
}

/** The bubble over selected text: style, bold, italic, underline, strike, code, link. */
// Defined once, outside any render: BlockNote mounts the toolbar as a component, so a new function on
// every render would remount it and close the link box the moment it opens.
function EditBubble() {
  return (
    <FormattingToolbar>
      <TypeSelect key="type" />
      <TableCellMergeButton key="merge" />
      <BasicTextStyleButton key="bold" basicTextStyle="bold" />
      <BasicTextStyleButton key="italic" basicTextStyle="italic" />
      <BasicTextStyleButton key="underline" basicTextStyle="underline" />
      <BasicTextStyleButton key="strike" basicTextStyle="strike" />
      <BasicTextStyleButton key="code" basicTextStyle="code" />
      <ColorStyleButton key="color" />
      <TextAlignButton key="left" textAlignment="left" />
      <TextAlignButton key="center" textAlignment="center" />
      <TextAlignButton key="right" textAlignment="right" />
      <FileCaptionButton key="caption" />
      <FileReplaceButton key="replace" />
      <FileDownloadButton key="download" />
      <FileDeleteButton key="delete" />
      <CreateLinkButton key="link" />
      <CommentButton key="comment" />
    </FormattingToolbar>
  );
}

function CommentBubble() {
  return (
    <FormattingToolbar>
      <CommentButton key="comment" label />
    </FormattingToolbar>
  );
}

export function SelectionBubble({ mode }: { mode: Mode }) {
  return <FormattingToolbarController formattingToolbar={mode === "comment" ? CommentBubble : EditBubble} />;
}

/** Opens the comment box on the selected text. */
function CommentButton({ label }: { label?: boolean }) {
  const editor = useBlockNoteEditor();
  const start = () => (editor.getExtension("comments") as { startPendingComment?: () => void } | undefined)?.startPendingComment?.();
  return (
    <button
      className={`dw-bubble-btn ${label ? "with-label" : ""}`}
      onMouseDown={(e) => (e.preventDefault(), start())}
      title={tr("Commenter")}
      aria-label={tr("Commenter")}
      type="button"
    >
      <Icon name="cmt" />
      {label && <span>{tr("Commenter")}</span>}
    </button>
  );
}

/** The comment box: BlockNote's composer plus "Send to the agent". */
/**
 * The comment box: BlockNote's composer, with an "@" menu to tag the team's
 * agents and people (the agent then sees the comment as a request for it).
 * Enter sends, Shift+Enter makes a new line.
 */
export function makeComposer(present: () => string[]) {
  return function Composer(props: { newCommentEditor: unknown }) {
    const ed = props.newCommentEditor as Editor;
    const [menu, setMenu] = useState<{ q: string; items: Taggable[]; index: number } | null>(null);
    const menuRef = useRef(menu);
    menuRef.current = menu;

    useEffect(() => {
      let seq = 0;
      const check = () => {
        const view = ed.prosemirrorView;
        if (!view) return;
        const { $from, empty } = view.state.selection;
        const before = empty ? $from.parent.textBetween(0, $from.parentOffset, undefined, "\ufffc") : "";
        const m = before.match(/(?:^|\s)@([\p{L}\d_.-]{0,30})$/u);
        if (!m) return setMenu(null);
        const q = m[1]!;
        const mine = ++seq;
        searchTaggable(q, present()).then((items) => {
          if (mine !== seq) return;
          setMenu(items.length ? { q, items, index: 0 } : null);
        });
      };
      const a = ed.onChange(check);
      const b = ed.onSelectionChange(check);
      return () => { a?.(); b?.(); };
    }, [ed]);

    const pick = (t: Taggable) => {
      const view = ed.prosemirrorView!;
      const m = menuRef.current;
      const to = view.state.selection.from;
      const from = to - (m?.q.length ?? 0) - 1;
      view.dispatch(view.state.tr.insertText(`@${t.name} `, from, to));
      setMenu(null);
      view.focus();
    };

    return (
      <div
        className="dw-composer"
        onKeyDownCapture={(e) => {
          const m = menuRef.current;
          if (m) {
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              e.stopPropagation();
              const n = m.items.length;
              setMenu({ ...m, index: (m.index + (e.key === "ArrowDown" ? 1 : n - 1)) % n });
              return;
            }
            if (e.key === "Enter" || e.key === "Tab") {
              e.preventDefault();
              e.stopPropagation();
              pick(m.items[m.index]!);
              return;
            }
            if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              setMenu(null);
              return;
            }
          }
          // Enter sends; we do it ourselves so the key never reaches the page text.
          if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
          e.preventDefault();
          e.stopPropagation();
          const root = e.currentTarget;
          setTimeout(() => root.querySelector<HTMLButtonElement>(".bn-comment-actions button, .bn-action-toolbar button")?.click(), 0);
        }}
      >
        <FloatingComposer {...(props as Parameters<typeof FloatingComposer>[0])} />
        <div className="dw-composer__hint">
          <kbd>@</kbd>{tr(" taguer quelqu'un ou ton agent")}
        </div>
        {menu && (
          <div className="dw-tag-menu" role="listbox" onMouseDown={(e) => e.preventDefault()}>
            {menu.items.map((t, i) => (
              <button
                key={`${t.kind}:${t.name}`}
                type="button"
                role="option"
                aria-selected={i === menu.index}
                className={`dw-tag-menu__it ${i === menu.index ? "is-on" : ""}`}
                onMouseEnter={() => setMenu({ ...menu, index: i })}
                onClick={() => pick(t)}
              >
                <span className={`dw-tag-av ${t.kind === "agent" ? "is-agent" : ""}`}>{t.name.slice(0, 1).toUpperCase()}</span>
                <span className="dw-tag-menu__name">{t.name}</span>
                {t.detail && <span className="dw-tag-menu__detail">{t.detail}</span>}
              </button>
            ))}
          </div>
        )}
      </div>
    );
  };
}

function TypeSelect() {
  const editor = useBlockNoteEditor();
  return <BlockTypeSelect items={blockTypeSelectItems(editor).filter((i) => i.type !== "toggleListItem")} />;
}

interface Heading {
  id: string;
  level: number;
  text: string;
}

function headingsOf(editor: Editor): Heading[] {
  const out: Heading[] = [];
  for (const b of editor.document) {
    if (b.type !== "heading") continue;
    const text = (Array.isArray(b.content) ? b.content : [])
      .map((c: { type: string; text?: string; props?: { title?: string } }) => c.text ?? c.props?.title ?? "")
      .join("")
      .trim();
    if (text) out.push({ id: b.id, level: Number(b.props?.level ?? 1), text });
  }
  return out;
}

/** A dash per heading at the left edge; hover shows the titles, click scrolls there. */
export function Outline({ editor, title }: { editor: Editor; title: string }) {
  const [items, setItems] = useState<Heading[]>(() => headingsOf(editor));
  const [current, setCurrent] = useState<string>("top");
  useEffect(() => {
    const update = () => setItems(headingsOf(editor));
    update();
    return editor.onChange(update);
  }, [editor]);
  useEffect(() => {
    const onScroll = () => {
      let on = "top";
      for (const h of items) {
        const el = document.querySelector(`.bn-block-outer[data-id="${CSS.escape(h.id)}"]`);
        if (el && el.getBoundingClientRect().top < 160) on = h.id;
      }
      setCurrent(on);
    };
    onScroll();
    const scroller = document.querySelector(".main") ?? window;
    scroller.addEventListener("scroll", onScroll, { passive: true });
    return () => scroller.removeEventListener("scroll", onScroll);
  }, [items]);
  if (items.length < 2) return null;
  const go = (id: string) => {
    const el = id === "top" ? document.querySelector(".page .title") : document.querySelector(`.bn-block-outer[data-id="${CSS.escape(id)}"]`);
    el?.scrollIntoView({ behavior: "smooth", block: "start" });
  };
  return (
    <nav className="dw-toc" aria-label={tr("Sommaire")}>
      <ol>
        <li>
          <button className={`l1 ${current === "top" ? "is-on" : ""}`} onClick={() => go("top")}>
            <i />
            <span>{title || tr("Sans titre")}</span>
          </button>
        </li>
        {items.map((h) => (
          <li key={h.id}>
            <button className={`l${Math.min(h.level + 1, 3)} ${current === h.id ? "is-on" : ""}`} onClick={() => go(h.id)}>
              <i />
              <span>{h.text}</span>
            </button>
          </li>
        ))}
      </ol>
    </nav>
  );
}
