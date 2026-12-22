import { findFont } from "./fonts.js";
import type { Hocuspocus } from "@hocuspocus/server";
import { McpServer, type CallToolResult } from "@modelcontextprotocol/server";
import * as Y from "yjs";
import { z } from "zod";
import {
  BlockNotFound,
  PageNotFound,
  addPage,
  blockEndText,
  deleteBlocks,
  prepareInsert,
  prepareReplace,
  readDocument,
  recordActivity,
  removePage,
  renamePage,
  setTitle,
  listPages,
  pmSchema,
  type Position,
} from "./doc-ops.js";
import { listSuggestions, resolveSuggestions, suggestEdit, TextNotFound } from "./suggestions.js";
import type { FileStore } from "./store.js";
import type { Right } from "./access.js";
import { listComments, replyToComment } from "./comments.js";

export interface WriteContext {
  hocuspocus: Hocuspocus;
  store: FileStore;
  /** Public address of the editor, used to build document links. */
  publicUrl: string;
  /** Name shown in the editor next to the agent's edits and cursor. */
  agentName: string;
  /** The agent's id in core (agt_…), for its avatar. */
  agentId?: string;
  /** Called before an agent changes a document, so people's latest text is kept as a version first. */
  beforeAgentEdit?: (id: string) => Promise<void>;
  createDocument(title: string): Promise<string>;
  /** Whether the person behind the agent may do this with a document. */
  may(id: string, right: Right): Promise<boolean>;
  /** The documents the person behind the agent may see, most recently changed first. */
  listDocuments(): ReturnType<FileStore["list"]>;
}

const INSTRUCTIONS = `Dada Write is a shared text editor, like Notion: people and agents write in the same document at the same time, and every change shows live in their editor.
Write in Markdown (headings, lists, checklists, tables, quotes, code, links, bold, italic).
A document can have several pages (tabs). To work on a document, call read_document first: it returns the list of pages, then the text and an outline with each block's id for one page (the first page unless you pass page_id).
Prefer small edits (add_content, replace_block, delete_blocks) to rewriting everything, so people who are typing do not lose their place.
Share the document link with the person so they can open it and write with you.`;

/** What each tool needs on the document it is given. A tool not named here needs to edit. */
const NEEDS: Record<string, Right> = {
  read_document: "view",
  list_comments: "view",
  list_suggestions: "view",
  reply_comment: "comment",
  suggest_edit: "propose",
};

const AGENT_COLOR = "#E8622C";

export function createMcpServer(ctx: WriteContext): McpServer {
  const server = new McpServer({ name: "Dada Write", version: "0.0.1" }, { instructions: INSTRUCTIONS });
  // Every tool that takes a document checks the person's rights on it first.
  const register = server.registerTool.bind(server) as (name: string, config: unknown, run: (...a: unknown[]) => unknown) => unknown;
  server.registerTool = ((name: string, config: unknown, run: (...a: unknown[]) => unknown) =>
    register(name, config, async (...a: unknown[]) => {
      const id = (a[0] as { document_id?: unknown } | undefined)?.document_id;
      if (typeof id === "string") {
        const refuse = (text: string) => ({ isError: true, content: [{ type: "text", text }] });
        if (!(await ctx.may(id, "view"))) return refuse(`No document with id ${id}. Call list_documents to see the documents.`);
        const need = NEEDS[name] ?? "edit";
        if (!(await ctx.may(id, need))) return refuse(`The person's role in this project does not allow this (it needs the right "${need}").`);
      }
      return run(...a);
    })) as typeof server.registerTool;
  const link = (id: string) => `${ctx.publicUrl}/d/${id}`;

  const ensureExists = async (id: string) => {
    if (!(await ctx.store.exists(id))) throw new UserError(`No document with id ${id}. Call list_documents to see the documents.`);
  };

  /** Applies a change through Hocuspocus, so open editors see it at once. */
  const edit = async (id: string, change: (doc: Y.Doc) => void, cursorBlockId?: string, pageId?: string) => {
    await ensureExists(id);
    await ctx.beforeAgentEdit?.(id).catch((e) => console.error("History:", e));
    const connection = await ctx.hocuspocus.openDirectConnection(id, { agent: ctx.agentName });
    try {
      await connection.transact((doc) => change(doc));
      if (cursorBlockId && connection.document) showAgentCursor(connection.document, cursorBlockId, ctx.agentName, pageId, ctx.agentId);
    } finally {
      await connection.disconnect();
    }
  };

  const read = async (id: string, pageId?: string) => {
    await ensureExists(id);
    const connection = await ctx.hocuspocus.openDirectConnection(id, { agent: ctx.agentName });
    try {
      return await readDocument(connection.document!, pageId);
    } finally {
      await connection.disconnect();
    }
  };

  server.registerTool(
    "list_documents",
    {
      title: "List documents",
      description: "Lists the documents, most recently changed first, with their id and link.",
      inputSchema: z.object({}),
    },
    guard(async () => {
      const docs = await ctx.listDocuments();
      const rows = docs.map((d) => ({ document_id: d.id, title: d.title || "Sans titre", updated_at: d.updatedAt, link: link(d.id) }));
      return ok(rows.length ? JSON.stringify(rows, null, 2) : "No documents yet. Use create_document.", { documents: rows });
    }),
  );

  server.registerTool(
    "create_document",
    {
      title: "Create a document",
      description: "Creates a document, optionally with a first draft in Markdown, and returns its link to share.",
      inputSchema: z.object({
        title: z.string().min(1).max(200).describe("The document's title."),
        markdown: z.string().optional().describe("Optional first content, in Markdown. Do not repeat the title as a heading."),
      }),
    },
    guard(async ({ title, markdown }) => {
      const id = await ctx.createDocument(title);
      let ids: string[] = [];
      if (markdown?.trim()) {
        const insert = await prepareInsert(markdown, { at: "end" });
        ids = insert.ids;
        await edit(id, (doc) => {
          insert.apply(doc);
          recordActivity(doc, { who: ctx.agentName, action: "a créé le document", blockIds: ids });
        }, ids[ids.length - 1]);
      }
      return ok(`Created "${title}". Link: ${link(id)}`, { document_id: id, link: link(id), block_ids: ids });
    }),
  );

  server.registerTool(
    "read_document",
    {
      title: "Read a document",
      description:
        "Returns a document's title, its pages, and for one page (the first unless page_id is given) its text as Markdown and an outline listing every block with its id, type and text. Use the ids with add_content, replace_block and delete_blocks.",
      inputSchema: z.object({ document_id: z.string(), page_id: z.string().optional().describe("Which page to read. Default: the first page.") }),
    },
    guard(async ({ document_id, page_id }) => {
      const view = await read(document_id, page_id);
      const outline = view.outline
        .map((b) => `${"  ".repeat(b.depth)}[${b.id}] ${b.type}${b.level ? ` ${b.level}` : ""}: ${b.text}`)
        .join("\n");
      const pages = view.pages.map((p) => `${p.id === view.page.id ? "*" : "-"} [${p.id}] ${p.title}`).join("\n");
      return ok(`# ${view.title || "Sans titre"}\n\nPages (* = shown below):\n${pages}\n\n## ${view.page.title}\n\n${view.markdown}\n\n---\nOutline of this page (block ids):\n${outline}`, {
        document_id,
        link: link(document_id),
        ...view,
      });
    }),
  );

  server.registerTool(
    "add_content",
    {
      title: "Add content",
      description:
        "Adds Markdown to a document: at the end (default), at the start, or right after a given block. People see it appear live.",
      inputSchema: z.object({
        document_id: z.string(),
        page_id: z.string().optional().describe("Which page. Default: the first page."),
        markdown: z.string().min(1),
        position: z.enum(["end", "start", "after"]).optional().describe("Where to add it. 'after' needs after_block_id."),
        after_block_id: z.string().optional(),
      }),
    },
    guard(async ({ document_id, page_id, markdown, position, after_block_id }) => {
      let pos: Position;
      if (position === "after" || (!position && after_block_id)) {
        if (!after_block_id) throw new UserError("position 'after' needs after_block_id.");
        pos = { at: "after", blockId: after_block_id };
      } else pos = { at: position === "start" ? "start" : "end" };
      const insert = await prepareInsert(markdown, pos, page_id);
      await edit(document_id, (doc) => {
        insert.apply(doc);
        recordActivity(doc, { who: ctx.agentName, action: "a ajouté du contenu", blockIds: insert.ids, pageId: page_id });
      }, insert.ids[insert.ids.length - 1], page_id);
      return ok(`Added ${insert.ids.length} block(s). New block ids: ${insert.ids.join(", ")}`, { block_ids: insert.ids });
    }),
  );

  server.registerTool(
    "replace_block",
    {
      title: "Replace a block",
      description: "Replaces one block with new Markdown (one or more blocks). Use it to rewrite a paragraph, a heading or a list item.",
      inputSchema: z.object({ document_id: z.string(), page_id: z.string().optional().describe("Which page. Default: the first page."), block_id: z.string(), markdown: z.string() }),
    },
    guard(async ({ document_id, page_id, block_id, markdown }) => {
      const replace = await prepareReplace(block_id, markdown, page_id);
      await edit(document_id, (doc) => {
        replace.apply(doc);
        recordActivity(doc, { who: ctx.agentName, action: "a réécrit un passage", blockIds: replace.ids, pageId: page_id });
      }, replace.ids[replace.ids.length - 1], page_id);
      return ok(`Replaced block ${block_id}. New block ids: ${replace.ids.join(", ")}`, { block_ids: replace.ids });
    }),
  );

  server.registerTool(
    "delete_blocks",
    {
      title: "Delete blocks",
      description: "Deletes blocks by id.",
      inputSchema: z.object({ document_id: z.string(), page_id: z.string().optional().describe("Which page. Default: the first page."), block_ids: z.array(z.string()).min(1) }),
    },
    guard(async ({ document_id, page_id, block_ids }) => {
      await edit(document_id, (doc) => {
        deleteBlocks(doc, block_ids, page_id);
        recordActivity(doc, { who: ctx.agentName, action: `a supprimé ${block_ids.length} bloc(s)`, blockIds: [], pageId: page_id });
      });
      return ok(`Deleted ${block_ids.length} block(s).`, {});
    }),
  );

  server.registerTool(
    "rename_document",
    {
      title: "Rename a document",
      description: "Changes a document's title.",
      inputSchema: z.object({ document_id: z.string(), title: z.string().min(1).max(200) }),
    },
    guard(async ({ document_id, title }) => {
      await edit(document_id, (doc) => setTitle(doc, title));
      return ok(`Renamed to "${title}".`, {});
    }),
  );

  server.registerTool(
    "set_document_font",
    {
      title: "Change a document's fonts",
      description:
        "Sets the font of a document's titles and headings, of its text, or both. Any Google Font works (by its exact name, e.g. \"Playfair Display\", \"Inter\"); the server hosts it, so readers never load anything from Google. Pass an empty string to go back to the project's theme font. Everyone with the document open sees the change at once.",
      inputSchema: z.object({
        document_id: z.string(),
        titles: z.string().max(80).optional().describe("Font for the title and headings, or \"\" for the theme's."),
        body: z.string().max(80).optional().describe("Font for the text, or \"\" for the theme's."),
      }),
    },
    guard(async ({ document_id, titles, body }) => {
      const pick = (name: string | undefined) => {
        if (name === undefined || name.trim() === "") return name === undefined ? undefined : "";
        const f = findFont(name);
        if (!f) throw new Error(`"${name}" is not a Google Font. Check the exact name on fonts.google.com.`);
        return f.family;
      };
      const t = pick(titles);
      const b = pick(body);
      if (t === undefined && b === undefined) throw new Error("Give titles, body or both.");
      await edit(document_id, (doc) => {
        const meta = doc.getMap("meta");
        if (t !== undefined) (t ? meta.set("font_titles", t) : meta.delete("font_titles"));
        if (b !== undefined) (b ? meta.set("font_body", b) : (meta.delete("font_body"), meta.delete("font")));
      });
      const said = [t !== undefined && `titles: ${t || "theme font"}`, b !== undefined && `text: ${b || "theme font"}`].filter(Boolean).join(", ");
      return ok(`Fonts set (${said}).`, { titles: t, body: b });
    }),
  );

  server.registerTool(
    "add_page",
    {
      title: "Add a page",
      description: "Adds a page (tab) at the end of a document, optionally with content in Markdown. Returns its page_id.",
      inputSchema: z.object({
        document_id: z.string(),
        title: z.string().min(1).max(120).describe("The page's name, shown on its tab."),
        markdown: z.string().optional(),
      }),
    },
    guard(async ({ document_id, title, markdown }) => {
      let page = { id: "", title };
      await edit(document_id, (doc) => {
        page = addPage(doc, title);
      });
      let ids: string[] = [];
      if (markdown?.trim()) {
        const insert = await prepareInsert(markdown, { at: "end" }, page.id);
        ids = insert.ids;
        await edit(document_id, (doc) => {
          insert.apply(doc);
          recordActivity(doc, { who: ctx.agentName, action: `a créé la page « ${title} »`, blockIds: ids, pageId: page.id });
        }, ids[ids.length - 1], page.id);
      }
      return ok(`Added page "${title}" (page_id ${page.id}).`, { page_id: page.id, block_ids: ids });
    }),
  );

  server.registerTool(
    "rename_page",
    {
      title: "Rename a page",
      description: "Changes a page's name.",
      inputSchema: z.object({ document_id: z.string(), page_id: z.string(), title: z.string().min(1).max(120) }),
    },
    guard(async ({ document_id, page_id, title }) => {
      await edit(document_id, (doc) => renamePage(doc, page_id, title));
      return ok(`Renamed the page to "${title}".`, {});
    }),
  );

  server.registerTool(
    "delete_page",
    {
      title: "Delete a page",
      description: "Deletes a page and its content. A document keeps at least one page. Ask the person before deleting a page they wrote.",
      inputSchema: z.object({ document_id: z.string(), page_id: z.string() }),
    },
    guard(async ({ document_id, page_id }) => {
      await edit(document_id, (doc) => removePage(doc, page_id));
      return ok(`Deleted the page.`, {});
    }),
  );

  server.registerTool(
    "list_comments",
    {
      title: "Read the comments",
      description:
        "Lists the open comment threads of a document: the text each one points at, its page, and what people wrote. for_agent is true when someone ticked \"Send to the agent\" or wrote @Claude: answer those, then call reply_comment (and make the change they ask for with replace_block or add_content).",
      inputSchema: z.object({ document_id: z.string(), include_resolved: z.boolean().optional() }),
    },
    guard(async ({ document_id, include_resolved }) => {
      await ensureExists(document_id);
      const connection = await ctx.hocuspocus.openDirectConnection(document_id, { agent: ctx.agentName });
      try {
        const doc = connection.document!;
        const pages = (await readDocument(doc)).pages.map((p: { id: string }) => p.id);
        const comments = listComments(doc, pages, include_resolved);
        const waiting = comments.filter((c) => c.for_agent).length;
        return ok(`${comments.length} open comment thread(s), ${waiting} waiting for you.\n` + JSON.stringify(comments, null, 1), { comments });
      } finally {
        await connection.disconnect();
      }
    }),
  );

  server.registerTool(
    "reply_comment",
    {
      title: "Answer a comment",
      description: "Replies in a comment thread, under the agent's name. Set resolve to true when the request is done (the thread closes, it stays in the history).",
      inputSchema: z.object({ document_id: z.string(), thread_id: z.string(), text: z.string().max(4000), resolve: z.boolean().optional() }),
    },
    guard(async ({ document_id, thread_id, text, resolve }) => {
      await ensureExists(document_id);
      const connection = await ctx.hocuspocus.openDirectConnection(document_id, { agent: ctx.agentName });
      try {
        await replyToComment(connection.document!, ctx.agentName, thread_id, text, !!resolve);
      } catch (e) {
        throw new UserError((e as Error).message);
      } finally {
        await connection.disconnect();
      }
      return ok(resolve ? "Replied and closed the thread." : "Replied.", {});
    }),
  );

  const pagesOf = async (doc: Y.Doc) => listPages(doc).map((p) => p.id);

  server.registerTool(
    "list_suggestions",
    {
      title: "Read the suggestions",
      description:
        "Lists the suggested changes of a document (suggestion mode, like track changes): for each, its id, page, block, the words added (inserted) and removed (deleted), and who suggested it. People accept or reject them in the editor; you can too with resolve_suggestion when they ask.",
      inputSchema: z.object({ document_id: z.string() }),
    },
    guard(async ({ document_id }) => {
      await ensureExists(document_id);
      const connection = await ctx.hocuspocus.openDirectConnection(document_id, { agent: ctx.agentName });
      try {
        const doc = connection.document!;
        const suggestions = listSuggestions(doc, pmSchema(), await pagesOf(doc));
        return ok(`${suggestions.length} suggestion(s).\n` + JSON.stringify(suggestions, null, 1), { suggestions });
      } finally {
        await connection.disconnect();
      }
    }),
  );

  server.registerTool(
    "suggest_edit",
    {
      title: "Suggest an edit",
      description:
        "Proposes to replace some words in one block, as a suggestion instead of an edit: the old words show struck through, the new ones underlined, and a person accepts or rejects. Use it when the person asked for suggestions, or for changes they should review. find must be the exact words from read_document (inside one block); replace can be empty to suggest a deletion.",
      inputSchema: z.object({ document_id: z.string(), block_id: z.string(), find: z.string().min(1).max(4000), replace: z.string().max(8000), page_id: z.string().optional() }),
    },
    guard(async ({ document_id, block_id, find, replace, page_id }) => {
      let id = "";
      try {
        await edit(document_id, (doc) => { id = suggestEdit(doc, pmSchema(), page_id ?? "main", block_id, find, replace, ctx.agentName); }, block_id, page_id);
      } catch (e) {
        if (e instanceof TextNotFound) throw new UserError(e.message);
        throw e;
      }
      return ok(`Suggested (id ${id}). People see it in the document and accept or reject it.`, { suggestion_id: id, link: link(document_id) });
    }),
  );

  server.registerTool(
    "resolve_suggestion",
    {
      title: "Accept or reject a suggestion",
      description: "Accepts (the change becomes the text) or rejects (the text goes back) one suggestion by id, or all of them when suggestion_id is omitted. Only do this when the person asked.",
      inputSchema: z.object({ document_id: z.string(), accept: z.boolean(), suggestion_id: z.string().optional() }),
    },
    guard(async ({ document_id, accept, suggestion_id }) => {
      let changed = 0;
      await edit(document_id, (doc) => {
        const pages = listPages(doc).map((p) => p.id);
        changed = resolveSuggestions(doc, pmSchema(), pages, accept, suggestion_id);
      });
      if (!changed) throw new UserError(suggestion_id ? `No suggestion ${suggestion_id}. Call list_suggestions.` : "There are no suggestions.");
      return ok(accept ? "Accepted." : "Rejected.", {});
    }),
  );

  return server;
}

/** Shows the agent's name and cursor at the end of what it just wrote, for a few seconds. */
const cursorTimers = new WeakMap<object, NodeJS.Timeout>();
function showAgentCursor(document: Y.Doc & { awareness?: { setLocalState(s: unknown): void } }, blockId: string, name: string, pageId?: string, agentId?: string) {
  const awareness = document.awareness;
  const text = blockEndText(document, blockId, pageId);
  if (!awareness || !text) return;
  const pos = Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(text, text.length));
  awareness.setLocalState({ user: { name, color: AGENT_COLOR, agent: "true", ...(agentId ? { id: agentId } : {}) }, cursor: { anchor: pos, head: pos } });
  clearTimeout(cursorTimers.get(document));
  cursorTimers.set(document, setTimeout(() => awareness.setLocalState(null), 8000));
}

class UserError extends Error {}

function ok(text: string, structured: Record<string, unknown>): CallToolResult {
  return { content: [{ type: "text", text }], structuredContent: structured };
}

function guard<A>(fn: (args: A) => Promise<CallToolResult>) {
  return async (args: A): Promise<CallToolResult> => {
    try {
      return await fn(args);
    } catch (e) {
      if (e instanceof UserError || e instanceof BlockNotFound || e instanceof PageNotFound || (e instanceof Error && e.message.startsWith("A document needs"))) return { isError: true, content: [{ type: "text", text: e.message }] };
      console.error(e);
      return { isError: true, content: [{ type: "text", text: `Something went wrong: ${(e as Error).message}` }] };
    }
  };
}
