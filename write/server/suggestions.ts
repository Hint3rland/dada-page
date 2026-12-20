import type { Node as PMNode, Schema } from "prosemirror-model";
import { EditorState, type Transaction } from "prosemirror-state";
import { updateYFragment, yXmlFragmentToProseMirrorRootNode } from "y-prosemirror";
import * as Y from "yjs";
import {
  applySuggestion,
  applySuggestions,
  revertSuggestion,
  revertSuggestions,
  transformToSuggestionTransaction,
} from "@handlewithcare/prosemirror-suggest-changes";
import type { SuggestionMeta } from "../shared/suggestions.js";

/**
 * Suggestions ("track changes") on the server: list them, accept or reject
 * them, and let the agent propose an edit as a suggestion instead of
 * changing the text. A page is read from Yjs into ProseMirror, changed with
 * the same commands the editor uses, then written back with y-prosemirror's
 * diff (blocks nobody touched keep their identity).
 */

export interface SuggestionInfo {
  id: string;
  page_id: string;
  kind: "insertion" | "deletion" | "modification" | "replacement";
  inserted: string;
  deleted: string;
  block_id: string | null;
  by: string | null;
  at: string | null;
}

const fragmentName = (p: string) => (p === "main" ? "document-store" : `page-${p}`);
const KINDS = ["insertion", "deletion", "modification"] as const;

function readPage(doc: Y.Doc, schema: Schema, pageId: string): PMNode {
  return yXmlFragmentToProseMirrorRootNode(doc.getXmlFragment(fragmentName(pageId)), schema);
}

function writePage(doc: Y.Doc, pageId: string, node: PMNode) {
  doc.transact(() => {
    updateYFragment(doc, doc.getXmlFragment(fragmentName(pageId)), node, { mapping: new Map(), isOMark: new Map() } as never);
  });
}

export function listSuggestions(doc: Y.Doc, schema: Schema, pages: string[]): SuggestionInfo[] {
  const meta = doc.getMap<SuggestionMeta>("suggestions");
  const found = new Map<string, SuggestionInfo>();
  for (const page of pages) {
    const root = readPage(doc, schema, page);
    let blockId: string | null = null;
    root.descendants((node) => {
      if (node.type.name === "blockContainer") blockId = (node.attrs.id as string) ?? null;
      for (const mark of node.marks) {
        if (!(KINDS as readonly string[]).includes(mark.type.name)) continue;
        const id = String(mark.attrs.id);
        const key = `${page}:${id}`;
        const m = meta.get(id);
        const s = found.get(key) ?? { id, page_id: page, kind: mark.type.name as SuggestionInfo["kind"], inserted: "", deleted: "", block_id: blockId, by: m?.name ?? m?.by ?? null, at: m?.at ?? null };
        const text = node.isText ? (node.text ?? "").replace(/\u200B/g, "") : "";
        if (mark.type.name === "insertion") s.inserted += text;
        if (mark.type.name === "deletion") s.deleted += text;
        if (s.kind !== mark.type.name && mark.type.name !== "modification") s.kind = "replacement";
        found.set(key, s);
      }
      return true;
    });
  }
  return [...found.values()];
}

type Cmd = (state: EditorState, dispatch?: (tr: Transaction) => void) => boolean;

/** Accept (apply) or reject (revert) one suggestion, or all of them when id is omitted. Returns how many pages changed. */
export function resolveSuggestions(doc: Y.Doc, schema: Schema, pages: string[], accept: boolean, id?: string): number {
  let changed = 0;
  const parsed = id === undefined ? undefined : /^\d+$/.test(id) ? Number(id) : id;
  for (const page of pages) {
    const state = EditorState.create({ schema, doc: readPage(doc, schema, page) });
    const cmd: Cmd = parsed === undefined ? (accept ? applySuggestions : revertSuggestions) : (accept ? applySuggestion(parsed) : revertSuggestion(parsed));
    let next: PMNode | null = null;
    cmd(state, (tr) => { if (tr.docChanged) next = tr.doc; });
    if (next) {
      writePage(doc, page, next);
      changed++;
    }
  }
  if (changed) {
    const meta = doc.getMap<SuggestionMeta>("suggestions");
    const still = new Set(listSuggestions(doc, schema, pages).map((s) => s.id));
    doc.transact(() => { for (const k of [...meta.keys()]) if (!still.has(k)) meta.delete(k); });
  }
  return changed;
}

export class TextNotFound extends Error {}

/**
 * The agent proposes to replace `find` with `replace` inside one block, as a
 * suggestion: the old words are struck through, the new ones underlined,
 * and a person accepts or rejects. Returns the suggestion id.
 */
export function suggestEdit(doc: Y.Doc, schema: Schema, pageId: string, blockId: string, find: string, replace: string, agent: string): string {
  const state = EditorState.create({ schema, doc: readPage(doc, schema, pageId) });
  let range: { from: number; to: number } | null = null;
  let blockFound = false;
  state.doc.descendants((node, pos) => {
    if (range || blockFound && node.type.name === "blockContainer") return false;
    if (node.type.name !== "blockContainer" || node.attrs.id !== blockId) return true;
    blockFound = true;
    // The block's own inline content is its first child (blockContent).
    const content = node.firstChild!;
    const start = pos + 2; // inside blockContainer, inside blockContent
    // Map text offsets to document positions, text node by text node.
    let text = "";
    const offsets: number[] = [];
    content.forEach((child, off) => {
      if (child.isText) for (let i = 0; i < child.text!.length; i++) { offsets.push(start + off + i); text += child.text![i]; }
      else { offsets.push(start + off); text += "￼"; }
    });
    const at = text.indexOf(find);
    if (at >= 0 && find.length) range = { from: offsets[at]!, to: offsets[at + find.length - 1]! + 1 };
    return false;
  });
  if (!blockFound) throw new TextNotFound(`No block ${blockId} on this page. Call read_document for the block ids.`);
  if (!range) throw new TextNotFound(`"${find}" is not in block ${blockId}. Copy the exact words from read_document.`);
  const { from, to } = range as { from: number; to: number };
  const tr = state.tr.insertText(replace, from, to);
  // Numeric ids, like the editor's (it numbers the next suggestion from the highest one).
  const tracked = transformToSuggestionTransaction(tr, state);
  const next = state.apply(tracked).doc;
  writePage(doc, pageId, next);
  // The id the transform used is on the marks it added.
  let id = "";
  next.nodesBetween(from, Math.min(next.content.size, from + replace.length + (to - from) + 2), (n) => {
    for (const m of n.marks) if (!id && (m.type.name === "insertion" || m.type.name === "deletion")) id = String(m.attrs.id);
    return !id;
  });
  if (id) doc.getMap<SuggestionMeta>("suggestions").set(id, { by: agent, name: agent, at: new Date().toISOString(), agent: true });
  return id;
}
