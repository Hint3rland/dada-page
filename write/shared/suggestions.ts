import { createExtension } from "@blocknote/core";
import { Mark, mergeAttributes } from "@tiptap/core";
import { suggestChanges } from "@handlewithcare/prosemirror-suggest-changes";

/**
 * Suggestion mode ("track changes"), like Google Docs or Claude's documents.
 *
 * While someone suggests, typing does not change the text: new text gets an
 * `insertion` mark, removed text a `deletion` mark, and format changes a
 * `modification` mark. Anyone with edit rights accepts or rejects them.
 *
 * The marks live in the shared document (Yjs), so everyone sees the same
 * suggestions, and the server knows them too (the agent can list, accept
 * and reject). The editing logic comes from
 * @handlewithcare/prosemirror-suggest-changes (MIT).
 *
 * The marks are in BlockNote's "annotation" group, so blocks accept them
 * (a whole new paragraph can be a suggestion), and `blocknoteIgnore` keeps
 * them out of the block API (Markdown export reads the text as it stands).
 */

const ANNOTATION = "annotation";

function idAttr() {
  return {
    id: {
      default: null as number | string | null,
      parseHTML: (el: HTMLElement) => {
        const v = el.getAttribute("data-id");
        try { return v ? JSON.parse(v) : null; } catch { return v; }
      },
      renderHTML: (a: Record<string, unknown>) => ({ "data-id": JSON.stringify(a.id) }),
    },
  };
}

const ignore = (name: string) => function (this: { name: string }, e: { name: string }) {
  return e.name === name ? { blocknoteIgnore: true } : {};
};

export const InsertionMark = Mark.create({
  name: "insertion",
  inclusive: false,
  excludes: "deletion modification insertion",
  group: ANNOTATION,
  addAttributes: idAttr,
  renderHTML({ HTMLAttributes }) {
    return ["ins", mergeAttributes(HTMLAttributes, { class: "dw-ins" }), 0];
  },
  parseHTML() { return [{ tag: "ins[data-id]" }]; },
  extendMarkSchema: ignore("insertion"),
});

export const DeletionMark = Mark.create({
  name: "deletion",
  inclusive: false,
  excludes: "insertion modification deletion",
  group: ANNOTATION,
  addAttributes: idAttr,
  renderHTML({ HTMLAttributes }) {
    return ["del", mergeAttributes(HTMLAttributes, { class: "dw-del" }), 0];
  },
  parseHTML() { return [{ tag: "del[data-id]" }]; },
  extendMarkSchema: ignore("deletion"),
});

export const ModificationMark = Mark.create({
  name: "modification",
  inclusive: false,
  excludes: "deletion insertion",
  group: ANNOTATION,
  addAttributes() {
    return {
      ...idAttr(),
      type: { default: "" },
      attrName: { default: null },
      previousValue: { default: null },
      newValue: { default: null },
    };
  },
  renderHTML({ HTMLAttributes }) {
    return ["span", mergeAttributes(HTMLAttributes, { class: "dw-mod", "data-type": "modification" }), 0];
  },
  parseHTML() { return [{ tag: "span[data-type='modification']" }]; },
  extendMarkSchema: ignore("modification"),
});

/** Marks only: for the server, which reads and edits but never types. */
export const SuggestionMarksExtension = createExtension(() => ({
  key: "suggestionMarks",
  tiptapExtensions: [InsertionMark, DeletionMark, ModificationMark],
}));

/** Marks + the plugin that remembers whether suggestion mode is on. */
export const SuggestionsExtension = createExtension(() => ({
  key: "suggestionMarks",
  tiptapExtensions: [InsertionMark, DeletionMark, ModificationMark],
  prosemirrorPlugins: [suggestChanges()],
}));

/** Who made a suggestion and when, kept in the Y map "suggestions" by id. */
export interface SuggestionMeta {
  by: string;
  name?: string;
  at: string;
  agent?: boolean;
}
