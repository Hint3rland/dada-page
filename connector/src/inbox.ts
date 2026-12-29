import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { ArtifactServerClient, CommentSummary, PageSummary } from "./artifact-server.js";

/**
 * The agent's inbox: open comments that ask the agent something with @Claude, @ChatGPT, @Agent or @IA.
 *
 * A comment cannot wake a Claude or ChatGPT conversation. Instead, the request waits in its thread,
 * and the next time the person works with the agent, check_inbox lists it. The agent does the work,
 * then answer_comment replies in the thread (marked with 🤖) and resolves it.
 *
 * A thread is waiting when its last request (an @mention, or a reply after the agent spoke) comes after
 * the agent's last reply, and it is still open. Statuses, intents, priorities and the event feed live in
 * core (/id/api/comments) when the connector has it.
 */

export const AGENT_MENTION = /(^|[\s(«"'])@(claude|chatgpt|agent|ia|ai)\b/i;
export const AGENT_REPLY_MARK = "🤖";

/** The @mentions in a comment, as written ("@Claude", "@Léa"). */
/** True when the text asks an agent: a generic handle, or one of the given agent names (e.g. "@Juliette"). */
export function asksAgent(body: string, names: readonly string[] = []): boolean {
  if (AGENT_MENTION.test(body)) return true;
  return names.some((name) => {
    const clean = name.trim();
    if (clean === "") return false;
    const escaped = clean.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(^|[\\s(«"'])@${escaped}(?![\\p{L}\\p{N}_])`, "iu").test(body);
  });
}

export function mentionsIn(body: string): string[] {
  return [...new Set([...body.matchAll(/(?:^|[\s(«"'])(@[\p{L}\p{N}_.-]+)/gu)].map((m) => m[1]!.replace(/[.-]+$/, "")))];
}

export interface InboxItem {
  status?: string;
  intent?: string;
  priority?: string;
  tag?: string;
  text_before?: string;
  text_after?: string;
  link?: string;
  page_id: string;
  page_name: string;
  thread_id: string;
  /** The comment that opened the thread. */
  comment: string;
  author: string;
  /** The latest message that asks the agent, when it is a reply rather than the comment itself. */
  request?: string;
  request_author?: string;
  /** What the comment is pinned to on the page, when known. */
  quoted?: string;
  selector?: string;
  asked_at: string;
}

interface Message {
  body: string;
  author: string;
  createdAt: string;
}

/** The last message that asks an agent (an @mention, or a reply after the agent spoke) and that no agent reply answers yet. */
export function pendingRequest(messages: Message[], names: readonly string[] = []): Message | null {
  let lastAsk = -1;
  let lastAnswer = -1;
  messages.forEach((m, i) => {
    if (m.body.trimStart().startsWith(AGENT_REPLY_MARK)) lastAnswer = i;
    // An @mention asks the agent; so does any reply in a thread the agent already answered.
    else if (asksAgent(m.body, names) || lastAnswer >= 0) lastAsk = i;
  });
  return lastAsk > lastAnswer ? messages[lastAsk]! : null;
}

export async function readInbox(client: ArtifactServerClient, options: { pages?: number; pageId?: string; names?: readonly string[] } = {}): Promise<InboxItem[]> {
  const pages: Pick<PageSummary, "pageId" | "name">[] = options.pageId
    ? [{ pageId: options.pageId, name: options.pageId }]
    : await client.listPages(options.pages ?? 50);
  const items: InboxItem[] = [];
  await eachLimited(pages, 5, async (page) => {
    let threads: CommentSummary[];
    try {
      threads = await client.listComments(page.pageId, "open");
    } catch {
      return; // a page the caller cannot read, or that was deleted
    }
    for (const t of threads) {
      const first: Message = { body: t.body, author: t.author, createdAt: t.createdAt };
      let messages = [first];
      if (t.replyCount > 0) {
        const full = await client.getThread(page.pageId, t.id);
        messages = [first, ...full.replies];
      } else if (!asksAgent(t.body, options.names)) {
        continue;
      }
      const ask = pendingRequest(messages, options.names);
      if (!ask) continue;
      items.push({
        page_id: page.pageId,
        page_name: page.name,
        thread_id: t.id,
        comment: t.body,
        author: t.author,
        ...(ask !== first ? { request: ask.body, request_author: ask.author } : {}),
        ...(t.quoted ? { quoted: t.quoted } : {}),
        ...(t.selector ? { selector: t.selector } : {}),
        ...(t.tag ? { tag: t.tag } : {}),
        asked_at: ask.createdAt,
      });
    }
  });
  return items.sort((a, b) => a.asked_at.localeCompare(b.asked_at));
}

/** What core keeps about a thread (status, intent, priority, who resolved it). */
export interface ThreadMeta {
  status: string;
  intent: string | null;
  priority: string | null;
  status_by: string | null;
  status_by_role: string | null;
}

const PRIORITY_ORDER: Record<string, number> = { blocking: 0, important: 1, suggestion: 2 };
const INTENT_LABEL: Record<string, string> = { fix: "fix", change: "change", question: "question", approve: "approve" };

/** Plain text of an HTML page, for the words around a comment. */
export function pageText(html: string): string {
  return html
    .replace(/<(script|style|template)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, " ")
    .trim();
}

/** The words just before and after the quoted text in the page, so the agent finds the spot without guessing. */
export function around(text: string, quoted: string, size = 160): { before: string; after: string } | null {
  const q = quoted.replace(/\s+/g, " ").trim();
  if (!q) return null;
  const at = text.indexOf(q.slice(0, 120));
  if (at < 0) return null;
  return { before: text.slice(Math.max(0, at - size), at).trim(), after: text.slice(at + q.length, at + q.length + size).trim() };
}

/** Core's comment API, through the connector's library client. Optional: without it, statuses are skipped. */
export interface CommentCore {
  core<T>(method: string, path: string, body?: unknown): Promise<T>;
}

/** A line of the agent's inbox in core: a task given to it, a proposal decided, a mention, a reply. */
export interface InboxLine {
  id: string;
  reason: "mention" | "reply" | "task" | "confirm" | "decided";
  reason_label: string;
  subject: { kind: "thread" | "task" | "proposal"; id: string };
  title: string;
  summary: string;
  excerpt: string | null;
  link: string;
  place: string | null;
  from: { id: string; name: string; role: string };
  count: number;
  at: string;
  read: boolean;
  done: boolean;
  done_at: string | null;
}

/** The inbox lines that are not comments (those come from the pages themselves): tasks and proposals. */
export function otherLines(lines: readonly InboxLine[]): InboxLine[] {
  return lines.filter((l) => l.subject.kind !== "thread");
}

function lineText(l: InboxLine): string {
  const what = l.subject.kind === "task" ? `task_id ${l.subject.id}` : l.subject.kind === "proposal" ? `proposal_id ${l.subject.id}` : `thread ${l.subject.id}`;
  return `- [${l.reason_label}] "${l.title}"${l.place ? ` (${l.place})` : ""}: ${l.summary} (${what}, inbox id ${l.id})${l.excerpt ? `\n  ${l.excerpt.replace(/\s+/g, " ").slice(0, 600)}` : ""}`;
}

export function registerInboxTools(server: McpServer, client: ArtifactServerClient, agentName: string, core?: CommentCore): void {
  const mark = async (page_id: string, thread_id: string, body: Record<string, unknown>): Promise<ThreadMeta | null> => {
    if (!core) return null;
    try {
      const out = await core.core<{ thread: ThreadMeta }>("POST", `/comments/threads/${encodeURIComponent(thread_id)}`, { page_id, ...body });
      return out.thread;
    } catch {
      return null; // statuses are a bonus; the comment work goes on without them
    }
  };

  server.registerTool(
    "check_inbox",
    {
      title: "Check the agent's inbox",
      description:
        "List the comments where people asked the agent something (by its own name, or @Claude, @ChatGPT, @Agent, @IA, or by replying after the agent spoke) and that no agent has answered yet, across recent pages and decks. " +
        "Each one comes with its intent (fix, change, question, approve), its priority (blocking first), and where it sits in the page (element, quoted text, the words around it). Reading them marks them \"seen\" for the people. " +
        "Call it when the person says they left comments for you, asks what is waiting, or at the start of work on their pages. Call mark_comment with \"doing\" before a long change, then answer_comment.",
      inputSchema: z.object({
        page_id: z.string().optional().describe("Only this page or deck. Omit to look across recent pages."),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ page_id }): Promise<CallToolResult> => {
      try {
        const items = await readInbox(client, { names: [agentName], ...(page_id ? { pageId: page_id } : {}) });
        // Statuses, intents and priorities from core.
        let metas: Record<string, ThreadMeta> = {};
        if (core && items.length) {
          try {
            metas = (await core.core<{ threads: Record<string, ThreadMeta> }>("POST", "/comments/threads/batch", { thread_ids: items.map((i) => i.thread_id) })).threads;
          } catch {
            metas = {};
          }
        }
        // The words around each comment, from the page itself (one read per page).
        const texts = new Map<string, { text: string; link?: string } | null>();
        for (const i of items) {
          if (!texts.has(i.page_id)) {
            try {
              const page = await client.readPage(i.page_id);
              texts.set(i.page_id, { text: pageText(page.text), ...(page.reviewLink ? { link: page.reviewLink } : {}) });
            } catch {
              texts.set(i.page_id, null);
            }
          }
          const page = texts.get(i.page_id);
          const near = page && i.quoted ? around(page.text, i.quoted) : null;
          const meta = metas[i.thread_id];
          Object.assign(i, {
            status: meta?.status ?? "open",
            ...(meta?.intent ? { intent: meta.intent } : {}),
            ...(meta?.priority ? { priority: meta.priority } : {}),
            ...(near ? { text_before: near.before, text_after: near.after } : {}),
            ...(page?.link ? { link: page.link } : {}),
          });
        }
        items.sort((a, b) => (PRIORITY_ORDER[a.priority ?? ""] ?? 3) - (PRIORITY_ORDER[b.priority ?? ""] ?? 3) || a.asked_at.localeCompare(b.asked_at));
        // The people see that the agent read them.
        await Promise.all(items.filter((i) => i.status === "open").map((i) => mark(i.page_id, i.thread_id, { status: "seen" })));
        // The agent's inbox in core: keep what it was asked (its history), and add the tasks and proposals waiting for it.
        let others: InboxLine[] = [];
        if (core && !page_id) {
          try {
            if (items.length)
              await core.core("POST", "/inbox/requests", {
                items: items.map((i) => ({ thread_id: i.thread_id, page_id: i.page_id, page_name: i.page_name, author: i.request_author ?? i.author, comment: i.request ?? i.comment, asked_at: i.asked_at, ...(i.link ? { link: i.link } : {}) })),
              });
            others = otherLines((await core.core<{ items: InboxLine[] }>("GET", "/inbox?view=todo&limit=50")).items);
            await Promise.all(others.filter((l) => !l.read).map((l) => core.core("POST", `/inbox/${l.id}`, { read: true }).catch(() => undefined)));
          } catch {
            others = []; // the comments above still stand
          }
        }

        const text = items.length
          ? `${items.length} request(s) waiting for you:\n` +
            items
              .map(
                (i) =>
                  `- "${i.page_name}" (page_id ${i.page_id}, thread_id ${i.thread_id})` +
                  `${i.priority ? ` [${i.priority}]` : ""}${i.intent ? ` [${INTENT_LABEL[i.intent] ?? i.intent}]` : ""}${i.status === "doing" ? " [in progress]" : ""}\n` +
                  (i.selector || i.quoted ? `  on ${i.tag ? `<${i.tag}> ` : ""}${i.selector ? `${i.selector} ` : ""}${i.quoted ? `"${i.quoted.slice(0, 100)}"` : ""}\n` : "") +
                  (i.text_before || i.text_after ? `  around: …${(i.text_before ?? "").slice(-60)} [HERE] ${(i.text_after ?? "").slice(0, 60)}…\n` : "") +
                  `  ${i.author}: ${i.comment}` +
                  (i.request ? `\n  latest, ${i.request_author}: ${i.request}` : ""),
              )
              .join("\n") +
            "\nDo what each one asks on its page or deck (publish_page, edit_deck... with the same id), then answer_comment on its thread. If it asks for more than that, ask the person you work for first. A question gets an answer only; an approve needs no change."
          : "No open comment asks the agent.";
        const more = others.length
          ? `\n\nAlso waiting for you (tasks and proposals):\n${others.map(lineText).join("\n")}\n` +
            "A task: take_task, do it, then update_task (if it asks for more than the work on that item, ask the person you work for first). A confirmed proposal: push_proposal. A proposal to rework: make the changes asked for, propose again, then mark_inbox_done. When a line needs nothing more from you, mark_inbox_done with its inbox id."
          : "";
        return { content: [{ type: "text", text: text + more }], structuredContent: { items, others } };
      } catch (error) {
        return { isError: true, content: [{ type: "text", text: `Could not read the inbox: ${error instanceof Error ? error.message : String(error)}` }] };
      }
    },
  );

  server.registerTool(
    "mark_comment",
    {
      title: "Mark a comment",
      description:
        "Tell the people where a comment stands: \"seen\" (you read it), \"doing\" (you are working on it now: call it before a change that takes more than a moment), or \"dismissed\" (you will not do it; say why with answer_comment first). " +
        "You may also set its intent (fix, change, question, approve) or priority (blocking, important, suggestion) when the person did not.",
      inputSchema: z.object({
        page_id: z.string(),
        thread_id: z.string(),
        status: z.enum(["seen", "doing", "dismissed"]).optional(),
        intent: z.enum(["fix", "change", "question", "approve"]).optional(),
        priority: z.enum(["blocking", "important", "suggestion"]).optional(),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ page_id, thread_id, status, intent, priority }): Promise<CallToolResult> => {
      if (!core) return { isError: true, content: [{ type: "text", text: "Statuses need the Dada server (core); this connector has none." }] };
      const meta = await mark(page_id, thread_id, { ...(status ? { status } : {}), ...(intent ? { intent } : {}), ...(priority ? { priority } : {}) });
      if (!meta) return { isError: true, content: [{ type: "text", text: "Could not mark the comment." }] };
      if (status === "dismissed") await client.resolveThread(page_id, thread_id).catch(() => undefined);
      return { content: [{ type: "text", text: `Thread ${thread_id}: ${meta.status}${meta.intent ? `, ${meta.intent}` : ""}${meta.priority ? `, ${meta.priority}` : ""}.` }], structuredContent: { thread: meta } };
    },
  );

  server.registerTool(
    "answer_comment",
    {
      title: "Answer a comment",
      description:
        "Reply in a comment thread, as the agent, and mark it done. Use it after doing what a comment asked (from check_inbox or read_comments): say in one or two sentences what you changed, or why you could not. " +
        "Set resolve to false when you ask the person a question back.",
      inputSchema: z.object({
        page_id: z.string(),
        thread_id: z.string(),
        reply: z.string().min(1).max(4000).describe("What you did, in the person's language. Short."),
        resolve: z.boolean().optional().describe("Default true: the thread is done. false: leave it open, for example to ask a question."),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ page_id, thread_id, reply, resolve }): Promise<CallToolResult> => {
      try {
        const replyId = await client.replyToThread(page_id, thread_id, `${AGENT_REPLY_MARK} ${agentName} : ${reply.trim()}`);
        if (resolve !== false) await client.resolveThread(page_id, thread_id);
        await mark(page_id, thread_id, { type: "reply", ...(replyId ? { message_id: replyId } : {}), status: resolve !== false ? "resolved" : "seen" });
        return { content: [{ type: "text", text: `Answered${resolve !== false ? " and resolved" : ""} thread ${thread_id}.` }] };
      } catch (error) {
        return { isError: true, content: [{ type: "text", text: `Could not answer: ${error instanceof Error ? error.message : String(error)}` }] };
      }
    },
  );

  if (core) {
    server.registerTool(
      "inbox_history",
      {
        title: "Read the agent's inbox history",
        description:
          "What people asked this agent, newest first, and what became of it: comments that cited it, tasks given to it, proposals confirmed or refused. " +
          "Use it to remember past requests (\"what did Léa ask you last week?\"), or to see what is still open. check_inbox is the one to call to start work.",
        inputSchema: z.object({
          view: z.enum(["todo", "done", "all"]).optional().describe("todo: still open; done: finished; all (default): both."),
          limit: z.number().int().min(1).max(200).optional(),
        }),
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      },
      async ({ view, limit }): Promise<CallToolResult> => {
        try {
          const out = await core.core<{ items: InboxLine[]; counts: { unread: number; todo: number; done_week: number } }>("GET", `/inbox?view=${view ?? "all"}&limit=${limit ?? 50}`);
          const text = out.items.length
            ? `${out.counts.todo} open, ${out.counts.done_week} done this week.\n` +
              out.items.map((l) => `${lineText(l)}\n  ${l.done ? `done ${l.done_at}` : l.read ? "seen, not done" : "new"} · asked ${l.at}`).join("\n")
            : "Nothing in the inbox history yet.";
          return { content: [{ type: "text", text }], structuredContent: out };
        } catch (error) {
          return { isError: true, content: [{ type: "text", text: `Could not read the inbox: ${error instanceof Error ? error.message : String(error)}` }] };
        }
      },
    );

    server.registerTool(
      "mark_inbox_done",
      {
        title: "Mark an inbox line done",
        description:
          "Close a line of your inbox that needs nothing more from you (by its inbox id, from check_inbox or inbox_history). " +
          "Most lines close on their own: answering the comment, finishing the task (update_task) or pushing the proposal closes them.",
        inputSchema: z.object({ id: z.string().describe("The inbox id, ntf_…") }),
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      },
      async ({ id }): Promise<CallToolResult> => {
        try {
          await core.core("POST", `/inbox/${encodeURIComponent(id)}`, { done: true });
          return { content: [{ type: "text", text: `Done: ${id}.` }] };
        } catch (error) {
          return { isError: true, content: [{ type: "text", text: `Could not mark it: ${error instanceof Error ? error.message : String(error)}` }] };
        }
      },
    );

    server.registerTool(
      "watch_comments",
      {
        title: "Watch comment events",
        description:
          "For an agent that stays on: the comment events of the team since a cursor (new comments, replies, statuses), oldest first. " +
          "Start with after=0 (or the last cursor you kept), handle the events, then call again with the returned next cursor. A live stream is also served at /id/api/comments/events (text/event-stream).",
        inputSchema: z.object({
          after: z.number().int().min(0).default(0),
          limit: z.number().int().min(1).max(200).default(50),
        }),
        annotations: { readOnlyHint: true, openWorldHint: false },
      },
      async ({ after, limit }): Promise<CallToolResult> => {
        try {
          const out = await core.core<{ events: { seq: number; type: string; page_id: string; thread_id: string; actor: string; role: string }[]; next: number; last: number }>(
            "GET",
            `/comments/events?after=${after}&limit=${limit}`,
          );
          const text = out.events.length
            ? out.events.map((e) => `#${e.seq} ${e.type} by ${e.actor} (${e.role}) on page_id ${e.page_id}, thread_id ${e.thread_id}`).join("\n") + `\nNext cursor: ${out.next}.`
            : `No new events. Cursor stays ${out.next}.`;
          return { content: [{ type: "text", text }], structuredContent: out };
        } catch (error) {
          return { isError: true, content: [{ type: "text", text: `Could not read the events: ${error instanceof Error ? error.message : String(error)}` }] };
        }
      },
    );
  }
}

async function eachLimited<T>(list: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, list.length) }, async () => {
    while (next < list.length) await fn(list[next++]!);
  });
  await Promise.all(workers);
}
