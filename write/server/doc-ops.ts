import type { Block } from "@blocknote/core";
import { ServerBlockNoteEditor } from "@blocknote/server-util";
import { getDocument } from "@blocknote/server-util/dom";
import * as Y from "yjs";
import { CommentsExtension, DefaultThreadStoreAuth } from "@blocknote/core/comments";
import { YjsThreadStore } from "@blocknote/core/yjs";
import { schema } from "../shared/schema.js";
import { SuggestionMarksExtension } from "../shared/suggestions.js";

/**
 * Everything the agent can do to a document, as plain functions on a Y.Doc.
 *
 * Edits are surgical: new blocks are built in a scratch Y.Doc from Markdown,
 * then cloned into the live document at the right place. Blocks nobody
 * touched keep their identity, so people typing at the same time keep
 * their cursor and their text.
 */

/** The Y.XmlFragment of the first page. Must match the web app. */
export const FRAGMENT = "document-store";

/**
 * A document holds one or more pages. Each page is its own Y.XmlFragment
 * in the same Y.Doc; the list of pages (id and name, in order) lives in
 * the "pages" array. The first page keeps the original fragment name, so
 * documents made before pages existed still open.
 */
export const FIRST_PAGE = "main";

export interface PageInfo {
  id: string;
  title: string;
}

export function fragmentName(pageId: string = FIRST_PAGE): string {
  return pageId === FIRST_PAGE ? FRAGMENT : `page-${pageId}`;
}

export function listPages(ydoc: Y.Doc): PageInfo[] {
  const pages = ydoc.getArray<PageInfo>("pages").toArray()
    // Two people can create the first entry at the same time: keep one per id.
    .filter((p, i, all) => all.findIndex((q) => q.id === p.id) === i);
  return pages.length ? pages : [{ id: FIRST_PAGE, title: "Page 1" }];
}

function pagesArray(ydoc: Y.Doc): Y.Array<PageInfo> {
  const arr = ydoc.getArray<PageInfo>("pages");
  if (arr.length === 0) arr.insert(0, [{ id: FIRST_PAGE, title: "Page 1" }]);
  return arr;
}

export function hasPage(ydoc: Y.Doc, pageId: string): boolean {
  return listPages(ydoc).some((p) => p.id === pageId);
}

export function addPage(ydoc: Y.Doc, title: string): PageInfo {
  const page = { id: crypto.randomUUID().slice(0, 8), title };
  pagesArray(ydoc).push([page]);
  return page;
}

export function renamePage(ydoc: Y.Doc, pageId: string, title: string): void {
  const arr = pagesArray(ydoc);
  const i = arr.toArray().findIndex((p) => p.id === pageId);
  if (i < 0) throw new PageNotFound(pageId);
  arr.delete(i, 1);
  arr.insert(i, [{ id: pageId, title }]);
}

/** Removes a page from the list. Its text stays in the history. The last page cannot be removed. */
export function removePage(ydoc: Y.Doc, pageId: string): void {
  const arr = pagesArray(ydoc);
  const i = arr.toArray().findIndex((p) => p.id === pageId);
  if (i < 0) throw new PageNotFound(pageId);
  if (arr.length === 1) throw new Error("A document needs at least one page.");
  arr.delete(i, 1);
  const fragment = ydoc.getXmlFragment(fragmentName(pageId));
  fragment.delete(0, fragment.length);
}

export class PageNotFound extends Error {
  constructor(id: string) {
    super(`No page with id ${id}. Call read_document to see the pages.`);
  }
}

let editor: ServerBlockNoteEditor | undefined;
function bn(): ServerBlockNoteEditor {
  // The comment mark must be in the schema: y-prosemirror deletes marks it does not know when it reads a page.
  const threadStore = new YjsThreadStore("server", new Y.Doc().getMap("threads"), new DefaultThreadStoreAuth("server", "editor"));
  editor ??= ServerBlockNoteEditor.create(
    { schema, extensions: [CommentsExtension({ threadStore, resolveUsers: async () => [] }), SuggestionMarksExtension()] },
    getDocument(),
  ) as unknown as ServerBlockNoteEditor;
  return editor;
}

/** The shared server editor (converts between Yjs, blocks, Markdown and HTML). */
export function serverEditor(): ServerBlockNoteEditor {
  return bn();
}

/** The ProseMirror schema of the editor (with comment and suggestion marks). */
export function pmSchema() {
  return (bn() as unknown as { editor: { pmSchema: import("prosemirror-model").Schema } }).editor.pmSchema;
}

export interface OutlineItem {
  id: string;
  type: string;
  /** Heading level, when the block is a heading. */
  level?: number;
  /** The block's text, cut to 120 characters. */
  text: string;
  /** Nesting depth, 0 for top-level blocks. */
  depth: number;
}

export interface DocumentView {
  title: string;
  page: PageInfo;
  pages: PageInfo[];
  markdown: string;
  outline: OutlineItem[];
}

export function getTitle(ydoc: Y.Doc): string {
  return (ydoc.getMap("meta").get("title") as string | undefined) ?? "";
}

export function setTitle(ydoc: Y.Doc, title: string): void {
  ydoc.getMap("meta").set("title", title);
}

export async function readDocument(ydoc: Y.Doc, pageId: string = FIRST_PAGE): Promise<DocumentView> {
  const pages = listPages(ydoc);
  const page = pages.find((p) => p.id === pageId);
  if (!page) throw new PageNotFound(pageId);
  const blocks = bn().yDocToBlocks(ydoc, fragmentName(pageId)) as Block[];
  const outline: OutlineItem[] = [];
  const walk = (list: Block[], depth: number) => {
    for (const b of list) {
      const text = blockText(b);
      outline.push({
        id: b.id,
        type: b.type,
        ...(b.type === "heading" ? { level: (b.props as { level?: number }).level } : {}),
        text: text.length > 120 ? `${text.slice(0, 117)}...` : text,
        depth,
      });
      walk(b.children as Block[], depth + 1);
    }
  };
  walk(blocks, 0);
  const markdown = blocks.length ? await bn().blocksToMarkdownLossy(blocks) : "";
  return { title: getTitle(ydoc), page, pages, markdown, outline };
}

export interface DocCover {
  title: string;
  /** The first picture or video of the document (an https or site address), if any. */
  image: string | null;
  video: string | null;
  /** The first lines of text, for a card without a picture. */
  lines: string[];
}

/** What a library card shows for this document: its first picture, else its first words. */
export function documentCover(ydoc: Y.Doc): DocCover {
  const out: DocCover = { title: getTitle(ydoc), image: null, video: null, lines: [] };
  const usable = (url: unknown): string | null => {
    const value = typeof url === "string" ? url.trim() : "";
    return /^https:\/\//i.test(value) || /^\/(?!\/)/.test(value) ? value : null;
  };
  const walk = (blocks: Block[]): void => {
    for (const b of blocks) {
      const props = (b.props ?? {}) as { url?: unknown };
      if (b.type === "image" && !out.image) out.image = usable(props.url);
      else if (b.type === "video" && !out.video) out.video = usable(props.url);
      else if (out.lines.length < 6) {
        const text = blockText(b).replace(/\s+/g, " ").trim();
        if (text) out.lines.push(text.slice(0, 200));
      }
      if (b.children?.length) walk(b.children as Block[]);
    }
  };
  for (const page of listPages(ydoc)) {
    walk(bn().yDocToBlocks(ydoc, fragmentName(page.id)) as Block[]);
    if (out.image) break;
  }
  return out;
}

function blockText(b: Block): string {
  const content = b.content as unknown;
  if (!Array.isArray(content)) return "";
  return content
    .map((c: { type: string; text?: string; content?: { text?: string }[] }) =>
      c.type === "text" ? (c.text ?? "") : c.type === "link" ? (c.content ?? []).map((t) => t.text ?? "").join("") : "",
    )
    .join("");
}

/** Builds block containers from Markdown in a scratch doc, ready to be cloned. */
async function markdownToContainers(markdown: string): Promise<{ elements: Y.XmlElement[]; ids: string[] }> {
  const blocks = await bn().tryParseMarkdownToBlocks(markdown);
  if (!blocks.length) return { elements: [], ids: [] };
  const scratch = bn().blocksToYDoc(blocks, FRAGMENT);
  const group = scratch.getXmlFragment(FRAGMENT).get(0) as Y.XmlElement;
  const elements = group.toArray().map((c) => (c as Y.XmlElement).clone() as Y.XmlElement);
  return { elements, ids: blocks.map((b) => b.id) };
}

/** The top-level blockGroup, created when the document is still empty. */
function rootGroup(ydoc: Y.Doc, pageId: string = FIRST_PAGE): Y.XmlElement {
  if (!hasPage(ydoc, pageId)) throw new PageNotFound(pageId);
  const fragment = ydoc.getXmlFragment(fragmentName(pageId));
  const first = fragment.get(0);
  if (first instanceof Y.XmlElement && first.nodeName === "blockGroup") return first;
  const group = new Y.XmlElement("blockGroup");
  fragment.insert(0, [group]);
  return group;
}

interface Located {
  parent: Y.XmlElement;
  index: number;
  element: Y.XmlElement;
}

function findBlock(group: Y.XmlElement, id: string): Located | undefined {
  const children = group.toArray();
  for (let i = 0; i < children.length; i++) {
    const c = children[i];
    if (!(c instanceof Y.XmlElement)) continue;
    if (c.getAttribute("id") === id) return { parent: group, index: i, element: c };
    for (const inner of c.toArray()) {
      if (inner instanceof Y.XmlElement && inner.nodeName === "blockGroup") {
        const found = findBlock(inner, id);
        if (found) return found;
      }
    }
  }
  return undefined;
}

/** A block whose only content is an empty paragraph. */
function isEmptyParagraph(el: Y.XmlElement): boolean {
  const kids = el.toArray();
  if (kids.length !== 1) return false;
  const p = kids[0];
  return p instanceof Y.XmlElement && p.nodeName === "paragraph" && p.toArray().every((t) => t instanceof Y.XmlText && t.length === 0);
}

export class BlockNotFound extends Error {
  constructor(id: string) {
    super(`No block with id ${id}. Call read_document to get the current block ids.`);
  }
}

export type Position = { at: "end" } | { at: "start" } | { at: "after"; blockId: string };

/**
 * Inserts Markdown as new blocks. Returns the new block ids.
 * The async Markdown parsing happens before the transaction, so the
 * caller can run `apply` inside a single Yjs transaction.
 */
export async function prepareInsert(markdown: string, position: Position, pageId: string = FIRST_PAGE) {
  const { elements, ids } = await markdownToContainers(markdown);
  const apply = (ydoc: Y.Doc) => {
    const group = rootGroup(ydoc, pageId);
    if (!elements.length) return;
    if (position.at === "after") {
      const found = findBlock(group, position.blockId);
      if (!found) throw new BlockNotFound(position.blockId);
      found.parent.insert(found.index + 1, elements);
      return;
    }
    // A fresh document holds one empty paragraph: replace it instead of writing after it.
    if (group.length === 1 && isEmptyParagraph(group.get(0) as Y.XmlElement)) {
      group.delete(0, 1);
    }
    if (position.at === "start") group.insert(0, elements);
    else {
      // Keep the trailing empty line people use to keep typing.
      const last = group.length ? (group.get(group.length - 1) as Y.XmlElement) : undefined;
      const index = last && isEmptyParagraph(last) && group.length > 1 ? group.length - 1 : group.length;
      group.insert(index, elements);
    }
  };
  return { apply, ids };
}

export async function prepareReplace(blockId: string, markdown: string, pageId: string = FIRST_PAGE) {
  const { elements, ids } = await markdownToContainers(markdown);
  const apply = (ydoc: Y.Doc) => {
    const found = findBlock(rootGroup(ydoc, pageId), blockId);
    if (!found) throw new BlockNotFound(blockId);
    found.parent.delete(found.index, 1);
    if (elements.length) found.parent.insert(found.index, elements);
  };
  return { apply, ids };
}

export function deleteBlocks(ydoc: Y.Doc, blockIds: string[], pageId: string = FIRST_PAGE): void {
  const group = rootGroup(ydoc, pageId);
  for (const id of blockIds) {
    const found = findBlock(group, id);
    if (!found) throw new BlockNotFound(id);
    found.parent.delete(found.index, 1);
  }
  if (group.length === 0) group.insert(0, [emptyParagraph()]);
}

function emptyParagraph(): Y.XmlElement {
  const container = new Y.XmlElement("blockContainer");
  container.setAttribute("id", crypto.randomUUID());
  const p = new Y.XmlElement("paragraph");
  p.insert(0, [new Y.XmlText()]);
  container.insert(0, [p]);
  return container;
}

/** The text node at the end of a block, for placing the agent's cursor. */
export function blockEndText(ydoc: Y.Doc, blockId: string, pageId: string = FIRST_PAGE): Y.XmlText | undefined {
  const found = findBlock(rootGroup(ydoc, pageId), blockId);
  if (!found) return undefined;
  const content = found.element.get(0);
  if (!(content instanceof Y.XmlElement)) return undefined;
  const texts = content.toArray().filter((t): t is Y.XmlText => t instanceof Y.XmlText);
  return texts[texts.length - 1];
}

/**
 * Records what the agent just did, so the editor can show it:
 * the blocks glow for a moment and a line says who changed what.
 */
export function recordActivity(ydoc: Y.Doc, activity: { who: string; action: string; blockIds: string[]; pageId?: string }): void {
  ydoc.getMap("activity").set("last", { ...activity, at: Date.now() });
}
