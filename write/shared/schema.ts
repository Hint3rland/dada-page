import { tr } from "../web/lang.js";
import { BlockNoteSchema, createInlineContentSpec, defaultInlineContentSpecs } from "@blocknote/core";

/**
 * The document schema, shared by the editor and the server.
 *
 * A mention is a link to something in the library (a project, a folder, a page,
 * a deck, a document), typed with "@". It keeps the target's id, kind and name,
 * and the address that opens it.
 */
export const KIND_LABELS: Record<string, string> = {
  project: "Projet",
  folder: "Dossier",
  page: "Page",
  deck: "Présentation",
  write: "Document",
  sheet: "Tableur",
};

const KIND_ICONS: Record<string, string> = {
  project: "◆",
  folder: "▸",
  page: "▢",
  deck: "▭",
  write: "≡",
  sheet: "▦",
};

export function kindIcon(kind: string): string {
  return KIND_ICONS[kind] ?? "↗";
}

export const Mention = createInlineContentSpec(
  {
    type: "mention",
    propSchema: {
      id: { default: "" },
      kind: { default: "" },
      title: { default: "" },
      href: { default: "" },
    },
    content: "none",
  },
  {
    render: (mention) => {
      const { id, kind, title, href } = mention.props;
      const a = document.createElement("a");
      a.className = `mention mention-${kind}`;
      a.href = href;
      a.dataset.mentionId = id;
      a.title = `${tr(KIND_LABELS[kind] ?? "Lien")} · ${title}`;
      const icon = document.createElement("span");
      icon.className = "mention-icon";
      icon.textContent = kindIcon(kind);
      a.append(icon, document.createTextNode(title));
      // Inside the editor a click would only place the cursor: open the target instead.
      a.addEventListener("click", (e) => {
        if (e.metaKey || e.ctrlKey) return;
        e.preventDefault();
        location.href = href;
      });
      return { dom: a };
    },
    toExternalHTML: (mention) => {
      const a = document.createElement("a");
      a.href = mention.props.href;
      a.textContent = `@${mention.props.title}`;
      return { dom: a };
    },
  },
);

/**
 * A footnote: a small number in the text, the note itself kept in the
 * `text` prop. Numbers follow the order in the page (CSS counter), and the
 * notes are listed under the page. Click a number to edit its note.
 */
export const Footnote = createInlineContentSpec(
  {
    type: "footnote",
    propSchema: { text: { default: "" } },
    content: "none",
  },
  {
    render: (note) => {
      const sup = document.createElement("sup");
      sup.className = "dw-fn";
      sup.dataset.fn = "1";
      sup.title = note.props.text || "Note vide";
      sup.setAttribute("role", "button");
      return { dom: sup };
    },
    toExternalHTML: (note) => {
      const span = document.createElement("span");
      span.textContent = ` (note : ${note.props.text})`;
      return { dom: span };
    },
  },
);

export const schema = BlockNoteSchema.create({
  inlineContentSpecs: { ...defaultInlineContentSpecs, mention: Mention, footnote: Footnote },
});
