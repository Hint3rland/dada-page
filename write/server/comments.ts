import { DefaultThreadStoreAuth } from "@blocknote/core/comments";
import { YjsThreadStore } from "@blocknote/core/yjs";
import * as Y from "yjs";

/** Comments live in the shared document, in the "threads" map that BlockNote's YjsThreadStore uses. */
export interface CommentInfo {
  thread_id: string;
  page_id: string | null;
  quote: string;
  resolved: boolean;
  for_agent: boolean;
  comments: { author: string; text: string; at: string }[];
}

type Body = { content?: { text?: string }[]; children?: Body }[];
const bodyText = (body: Body): string =>
  (body ?? []).map((b) => [(b.content ?? []).map((c) => c.text ?? "").join(""), bodyText(b.children ?? [])].filter(Boolean).join("\n")).join("\n");

/** The text each thread is attached to, and on which page. */
function quotes(doc: Y.Doc, pages: string[]) {
  const out = new Map<string, { page: string; text: string }>();
  const fragmentName = (p: string) => (p === "main" ? "document-store" : `page-${p}`);
  const walk = (node: Y.XmlElement | Y.XmlFragment, page: string) => {
    for (const child of node.toArray()) {
      if (child instanceof Y.XmlText) {
        for (const op of child.toDelta() as { insert: unknown; attributes?: Record<string, { threadId?: string }> }[]) {
          if (typeof op.insert !== "string" || !op.attributes) continue;
          for (const [k, v] of Object.entries(op.attributes)) {
            if (!k.startsWith("comment") || !v?.threadId) continue;
            const prev = out.get(v.threadId);
            out.set(v.threadId, { page, text: (prev?.text ?? "") + op.insert });
          }
        }
      } else if (child instanceof Y.XmlElement) walk(child, page);
    }
  };
  for (const p of pages) walk(doc.getXmlFragment(fragmentName(p)), p);
  return out;
}

export function listComments(doc: Y.Doc, pages: string[], includeResolved = false): CommentInfo[] {
  const threads = doc.getMap("threads").toJSON() as Record<string, { id: string; resolved: boolean; comments: { userId: string; body: Body; createdAt: number; deletedAt?: number }[] }>;
  const requests = doc.getMap("agent_requests").toJSON() as Record<string, { done?: boolean }>;
  const where = quotes(doc, pages);
  return Object.values(threads)
    .filter((t) => includeResolved || !t.resolved)
    .map((t) => {
      const texts = t.comments.filter((c) => !c.deletedAt).map((c) => ({ author: c.userId, text: bodyText(c.body), at: new Date(c.createdAt).toISOString() }));
      const asked = !!requests[t.id] && !requests[t.id]!.done;
      const isAgent = (a?: string) => !!a && /^(claude|chatgpt|agent|ia)$/i.test(a);
      const last = texts[texts.length - 1];
      const mentioned = !isAgent(last?.author) && (texts.some((c) => /@(claude|chatgpt|agent|ia|l'agent)\b/i.test(c.text)) || texts.slice(0, -1).some((c) => isAgent(c.author)));
      return {
        thread_id: t.id,
        page_id: where.get(t.id)?.page ?? null,
        quote: where.get(t.id)?.text ?? "",
        resolved: t.resolved,
        for_agent: asked || mentioned,
        comments: texts,
      };
    });
}

const paragraph = (text: string) =>
  text.split(/\n+/).map((line) => ({
    id: crypto.randomUUID(),
    type: "paragraph",
    props: { backgroundColor: "default", textColor: "default", textAlignment: "left" },
    content: [{ type: "text", text: line, styles: {} }],
    children: [],
  }));

export async function replyToComment(doc: Y.Doc, agent: string, threadId: string, text: string, resolve: boolean) {
  const threads = doc.getMap("threads");
  if (!threads.has(threadId)) throw new Error(`No comment thread with id ${threadId}. Call list_comments to see them.`);
  const store = new YjsThreadStore(agent, threads, new DefaultThreadStoreAuth(agent, "editor"));
  if (text.trim()) await store.addComment({ threadId, comment: { body: paragraph(text) } });
  if (resolve) await store.resolveThread({ threadId });
  const requests = doc.getMap("agent_requests");
  const r = requests.get(threadId) as Record<string, unknown> | undefined;
  if (r) requests.set(threadId, { ...r, done: true });
}
