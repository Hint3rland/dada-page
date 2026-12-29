import type { Node as PMNode, Schema } from "prosemirror-model";
import { EditorState, type Transaction } from "prosemirror-state";
import { revertSuggestions } from "@handlewithcare/prosemirror-suggest-changes";
import { yXmlFragmentToProseMirrorRootNode } from "y-prosemirror";
import * as Y from "yjs";
import type { Right } from "./access.js";

/**
 * What someone who may comment or suggest, but not edit, may send to a live document.
 *
 * Comments and suggestions live in the document itself, so these people have a writing connection. Each change they
 * send is tried on a copy first:
 *   - comment: the text stays the same, once the comments' marks are set aside;
 *   - suggest: the text stays the same, once every suggestion is refused.
 * The title, the tabs and the fonts never change.
 */

/** Parts of the document that only hold comments and requests, open to whoever may comment. */
const TALK = new Set(["threads", "agent_requests"]);
const isPage = (name: string) => name === "document-store" || name.startsWith("page-");

type Json = { [key: string]: Json } | Json[] | string | number | boolean | null | undefined;
interface Piece {
  type?: string;
  text?: string;
  attrs?: Record<string, unknown>;
  marks?: { type: string; attrs?: Record<string, unknown> }[];
  content?: Piece[];
}

/** An empty last paragraph is added by the editor as soon as a page opens: it does not count. */
function withoutEmptyEnd(blocks: string[]): string {
  let end = blocks.length;
  while (end > 0 && blocks[end - 1] === "") end--;
  return blocks.slice(0, end).join("\n");
}

/** A page as it is stored, without the comments' marks. */
function stored(fragment: Y.XmlFragment): string {
  const read = (node: unknown): Json => {
    if (node instanceof Y.XmlText) {
      const out: { insert: Json; attributes: Json }[] = [];
      for (const op of node.toDelta() as { insert: Json; attributes?: Record<string, Json> }[]) {
        const attributes = Object.fromEntries(Object.entries(op.attributes ?? {}).filter(([k]) => !k.startsWith("comment")).sort(([a], [b]) => (a < b ? -1 : 1)));
        const last = out.at(-1);
        if (last && typeof last.insert === "string" && typeof op.insert === "string" && JSON.stringify(last.attributes) === JSON.stringify(attributes)) last.insert += op.insert;
        else out.push({ insert: op.insert, attributes });
      }
      return out as unknown as Json;
    }
    if (node instanceof Y.XmlElement) {
      const attributes = Object.fromEntries(Object.entries(node.getAttributes() as Record<string, Json>).sort(([a], [b]) => (a < b ? -1 : 1)));
      return [node.nodeName, attributes, node.toArray().map(read)];
    }
    return String(node);
  };
  const emptyParagraph = (n: unknown) =>
    n instanceof Y.XmlElement && n.nodeName === "blockContainer" && n.length === 1 && n.get(0) instanceof Y.XmlElement && (n.get(0) as Y.XmlElement).nodeName === "paragraph" && (n.get(0) as Y.XmlElement).toArray().every((t) => t instanceof Y.XmlText && t.length === 0);
  return withoutEmptyEnd(
    fragment.toArray().flatMap((group) =>
      group instanceof Y.XmlElement && group.nodeName === "blockGroup" ? group.toArray().map((b) => (emptyParagraph(b) ? "" : JSON.stringify(read(b)))) : [JSON.stringify(read(group))],
    ),
  );
}

/** A page as it reads once every suggestion is refused, without the comments' marks. */
function original(fragment: Y.XmlFragment, schema: Schema): string {
  const state = EditorState.create({ schema, doc: yXmlFragmentToProseMirrorRootNode(fragment, schema) });
  let root: PMNode = state.doc;
  revertSuggestions(state, (tr: Transaction) => void (root = tr.doc));
  const read = (piece: Piece): Json => {
    const inside: Json[] = [];
    let text: { text: string; marks: string } | undefined;
    for (const c of piece.content ?? []) {
      if (c.type !== "text") {
        inside.push(read(c));
        text = undefined;
        continue;
      }
      const marks = JSON.stringify((c.marks ?? []).filter((m) => !m.type.startsWith("comment")));
      const words = (c.text ?? "").replace(/\u200B/g, "");
      if (!words) continue;
      if (text?.marks === marks) text.text += words;
      else inside.push((text = { text: words, marks }) as unknown as Json);
    }
    return [piece.type, (piece.attrs ?? {}) as Json, JSON.stringify((piece.marks ?? []).filter((m) => !m.type.startsWith("comment"))), inside];
  };
  const blocks = ((root.toJSON() as Piece).content ?? []).flatMap((g) => (g.type === "blockGroup" ? (g.content ?? []) : [g]));
  return withoutEmptyEnd(blocks.map((b) => (b.type === "blockContainer" && b.content?.length === 1 && b.content[0]!.type === "paragraph" && !b.content[0]!.content?.length ? "" : JSON.stringify(read(b)))));
}

/** The other parts: the title and fonts (meta), the tabs (pages), what an agent just did (activity). */
const plainPart = (doc: Y.Doc, name: string): string => JSON.stringify(name === "pages" ? doc.getArray(name).toJSON() : doc.getMap(name).toJSON());

function copyOf(doc: Y.Doc): Y.Doc {
  const copy = new Y.Doc();
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc));
  return copy;
}
/** Changes that wait for others before they show: they could slip in later, so none may be left. */
const waiting = (doc: Y.Doc) => doc.store.pendingStructs !== null || doc.store.pendingDs !== null;

/** Whether this person may send this change. */
export function mayApply(doc: Y.Doc, update: Uint8Array, rights: ReadonlySet<Right>, schema: Schema): boolean {
  if (rights.has("edit")) return true;
  const suggests = rights.has("propose");
  if (!suggests && !rights.has("comment")) return false;
  try {
    const before = copyOf(doc);
    const after = copyOf(doc);
    let changed = false;
    after.on("update", () => (changed = true));
    Y.applyUpdate(after, update);
    if (waiting(after) && !waiting(before)) return false;
    if (!changed) return true;
    for (const name of after.share.keys()) {
      if (TALK.has(name) || (suggests && name === "suggestions")) continue;
      if (!isPage(name)) {
        if (!before.share.has(name) && !["meta", "pages", "activity", "suggestions"].includes(name)) return false;
        if (plainPart(before, name) !== plainPart(after, name)) return false;
        continue;
      }
      const [was, is] = [before.getXmlFragment(name), after.getXmlFragment(name)];
      if (stored(was) === stored(is)) continue;
      if (!suggests || original(was, schema) !== original(is, schema)) return false;
    }
    return true;
  } catch (e) {
    console.error("A change could not be checked:", (e as Error).message);
    return false;
  }
}
