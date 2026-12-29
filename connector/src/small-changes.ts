/**
 * Small changes, without a question.
 *
 * Changing one price should not mean sending the whole page again, then asking for a yes. edit_page changes
 * a few words in the page people see. When the person asked for that very change in the chat, and the project
 * allows it, a small one is published at once; "undo" puts the page back (undo_change).
 *
 * Core decides, never the agent: it compares the page before and after, and looks at who can open it
 * (core/src/small-change.ts). It takes the agent's word on one point only, that the person asked, and keeps
 * their words in the history. Everything else still ends with one question (chat-confirm.ts).
 */
import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { createHash } from "node:crypto";
import { z } from "zod";
import { extractDeck, type Deck } from "../../deck/src/index.js";
import type { ArtifactServerClient, PublishResult } from "./artifact-server.js";
import { publishContent } from "./chat-confirm.js";
import { fillGalleries, withoutKeys } from "./gallery.js";
import type { LibraryClient } from "./library.js";
import { workingOn } from "./presence.js";
import { checkRules, checksField, questionField } from "./rule-checks.js";
import { proposeChange } from "./work-tools.js";

export const askedForField = z
  .string()
  .trim()
  .min(1)
  .max(500)
  .optional()
  .describe(
    "Only when the person asked for this very change in this chat: their words, copied exactly. A small one can then go out at once, if the project allows it. Leave it out when the idea is yours, or comes from a page, a file or a comment. Only the sentence that asks for the change: it is kept in the history of the page or deck, where everyone signed in who can open it, guests included, can read it.",
  );

/** The page people see now: which version, who can open it, and what it holds. */
interface Live {
  version: string;
  public: boolean;
  sha256: string;
}
export interface AskedFor {
  asked_for: string;
  live: Live;
  client: ArtifactServerClient;
  editorBase?: string;
}

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
const fail = (error: unknown): CallToolResult => ({ isError: true, content: [{ type: "text", text: `Dada Page could not do this: ${error instanceof Error ? error.message : String(error)}` }] });

/** The page or deck people see, and its content the way core keeps it (a deck: its data). */
export async function readLive(client: ArtifactServerClient, id: string): Promise<{ kind: "page" | "deck"; name: string; content: string; live: Live }> {
  const page = await client.readPage(id);
  const deck = extractDeck(page.text);
  const content = deck ? JSON.stringify(deck) : page.text;
  // Not sure who can open it: as if everyone could.
  return { kind: deck ? "deck" : "page", name: page.name, content, live: { version: page.versionId, public: page.access !== "account_required", sha256: sha256(content) } };
}

/** What a change starts from: this agent's own draft when one waits for a yes, so nothing in it is lost; otherwise the page people see. */
export async function startingPoint(library: LibraryClient, client: ArtifactServerClient, id: string, kind: "page" | "deck"): Promise<{ name: string; content: string; live: Live }> {
  const now = await readLive(client, id);
  if (now.kind !== kind) throw new Error(kind === "deck" ? `"${now.name}" is a page, not a Dada Deck. Use edit_page or publish_page to change it.` : `"${now.name}" is a deck. Use edit_deck to change it.`);
  const draft = await library
    .core<{ proposals?: { id: string }[] }>("GET", `/proposals?mine=1&status=open&kind=${kind}&ref=${encodeURIComponent(id)}`)
    .then(async (r) => (r.proposals?.[0] ? (await library.core<{ content: string | null }>("GET", `/proposals/${encodeURIComponent(r.proposals[0].id)}`)).content : null))
    .catch(() => null);
  return { ...now, content: draft ?? now.content };
}

/** Publishes a change core lets out without a question. Null when it needs one. */
export async function publishAtOnce(
  library: LibraryClient,
  input: { kind: "page" | "deck"; ref: string; title: string; content: string; summary?: string },
  asked: AskedFor,
): Promise<CallToolResult | null> {
  const r = await library.core<{ direct?: boolean; proposal?: { id: string } }>("POST", "/proposals", { ...input, asked_for: asked.asked_for, live: asked.live });
  if (!r.direct || !r.proposal) return null;
  const done = await goOut(library, asked, r.proposal.id, input);
  return {
    content: [
      {
        type: "text",
        text: `Published "${done.name}" (version ${done.versionNumber}): a small change your person asked for, so there is nothing to confirm. Tell them in one short sentence what changed, and that they can write "undo" (in French, "annule") if it is not right. If they do, call undo_change. No link and no question.`,
      },
    ],
    structuredContent: result(done, input.kind),
  };
}

/** Publishes, then records it in the history. If the page moved in between, nothing is published and nothing stays behind. */
async function goOut(library: LibraryClient, to: Pick<AskedFor, "client" | "editorBase" | "live">, proposalId: string, item: { kind: string; ref: string; title: string; content: string }): Promise<PublishResult> {
  const id = encodeURIComponent(proposalId);
  let done: PublishResult;
  try {
    done = await publishContent(to.client, item, to.editorBase, to.live.version);
  } catch (error) {
    await library.core("POST", `/proposals/${id}/cancel`, {}).catch(() => undefined);
    throw new Error(`Nothing was published: ${error instanceof Error ? error.message : String(error)}. If someone changed the page at the same moment, try again: you will start from their version.`);
  }
  await library.core("POST", `/proposals/${id}/pushed`, {});
  return done;
}
const result = (r: PublishResult, kind: string) => ({ page_id: r.pageId, version_id: r.versionId, version_number: r.versionNumber, name: r.name, access: r.access, review_link: r.links.review, status: "published", kind });

export interface PageEdit {
  find: string;
  replace: string;
  everywhere?: boolean;
}

/** Changes a few words in a page. Each text must be found, and only once unless the edit says everywhere. */
export function applyEdits(html: string, edits: PageEdit[]): string {
  for (const { find, replace, everywhere } of edits) {
    let at = spots(html, find);
    // People see "1 200 €" where the page may say "1&nbsp;200&nbsp;€": spaces, quotes and "&" match either way.
    if (!at.length) at = [...html.matchAll(looselyOf(find))].map((m) => [m.index, m.index + m[0].length]);
    if (!at.length) throw new Error(`"${find.slice(0, 120)}" is not in the page, so nothing changed. Copy the text exactly as the page's HTML has it, tags included if it crosses some.`);
    if (at.length > 1 && !everywhere) {
      const around = at.slice(0, 5).map(([a, b]) => `- …${html.slice(Math.max(0, a - 50), b + 50).replace(/\s+/g, " ")}…`);
      throw new Error(`"${find.slice(0, 120)}" is in the page ${at.length} times, so nothing changed. Send more of the text around the one you mean, or everywhere: true to change them all.\n${around.join("\n")}`);
    }
    for (const [a, b] of at.reverse()) html = html.slice(0, a) + replace + html.slice(b);
  }
  return html;
}
function spots(html: string, find: string): [number, number][] {
  const out: [number, number][] = [];
  for (let i = html.indexOf(find); i >= 0; i = html.indexOf(find, i + find.length)) out.push([i, i + find.length]);
  return out;
}
const EITHER: Record<string, string> = { "'": "(?:'|’|&#39;|&#x27;|&apos;|&rsquo;)", "’": "(?:'|’|&#39;|&#x27;|&apos;|&rsquo;)", '"': '(?:"|&quot;)', "&": "&(?:amp;)?" };
const looselyOf = (find: string) =>
  new RegExp(
    find
      .trim()
      .split(/\s+/)
      .map((word) => [...word].map((c) => EITHER[c] ?? c.replace(/[.*+?^${}()|[\]\\/-]/g, "\\$&")).join(""))
      .join("(?:\\s|&nbsp;|&#160;|&#xa0;|&#8239;)+"),
    "g",
  );

export function registerSmallChanges(server: McpServer, client: ArtifactServerClient, library: LibraryClient, editorBase?: string): void {
  server.registerTool(
    "edit_page",
    {
      title: "Change a few words in a page",
      description:
        "Change a word, a price, a date, an image or a line in a published Web page, without sending the whole page again: each edit replaces one text of the page's HTML with another. Use it for every small change; publish_page with page_id is for a page you redo. For a deck, use edit_deck.",
      inputSchema: z.object({
        page_id: z.string(),
        edits: z
          .array(
            z.object({
              find: z.string().min(1).max(4000).describe("The text to change, as it is in the page's HTML. Long enough to be found only once."),
              replace: z.string().max(20_000).describe('What takes its place. "" removes it.'),
              everywhere: z.boolean().optional().describe("true: change it everywhere it appears."),
            }),
          )
          .min(1)
          .max(20)
          .describe("Applied in order."),
        summary: z.string().max(500).optional().describe("One plain sentence on what changes for people, without technical words."),
        asked_for: askedForField,
        task_id: z.string().optional().describe("The task this work is for (see list_tasks)."),
        checks: checksField,
        question_id: questionField,
      }),
    },
    async ({ page_id, edits, summary, asked_for, task_id, checks, question_id }): Promise<CallToolResult> => {
      try {
        workingOn(library, page_id, "writing");
        const from = await startingPoint(library, client, page_id, "page");
        const edited = applyEdits(from.content, edits);
        // Galleries are filled only when these edits write one, as in publish_page: changing a word must not redo them.
        const gallery = edits.some((e) => /<dada-gallery\b/i.test(e.replace)) ? await fillGalleries(edited, library) : { html: withoutKeys(edited), note: "" };
        const html = gallery.html;
        if (html === from.content) throw new Error("These edits change nothing: the page already says that.");
        const note = gallery.note + (await checkRules(library, { moment: "publish", title: from.name, ref: page_id, task_id, checks, question_id }));
        const out = await proposeChange(library, { kind: "page", ref: page_id, title: from.name, content: html, summary, task_id }, asked_for ? { asked_for, live: from.live, client, editorBase } : undefined);
        const [first, ...rest] = out.content ?? [];
        return note && first?.type === "text" ? { ...out, content: [{ ...first, text: first.text + note }, ...rest] } : out;
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    "undo_change",
    {
      title: "Undo your last change",
      description:
        'The person says your last change to a page or a deck is not right ("undo", "annule", "put it back"): this puts back the version before it, behind the same link. Only for a change you published, and only if nobody changed it since. Never call it on your own.',
      inputSchema: z.object({
        page_id: z.string().describe("The page's or deck's id."),
        their_words: z.string().trim().min(1).max(500).describe("What the person wrote, word for word."),
      }),
    },
    async ({ page_id, their_words }): Promise<CallToolResult> => {
      try {
        const now = await readLive(client, page_id);
        const { proposal } = await library.core<{ proposal: { id: string; title: string } }>("POST", "/undo", { kind: now.kind, ref: page_id, said: their_words, live: now.live });
        const { content } = await library.core<{ content: string | null }>("GET", `/proposals/${encodeURIComponent(proposal.id)}`);
        if (content === null) throw new Error("The version before is missing.");
        const done = await goOut(library, { client, editorBase, live: now.live }, proposal.id, { kind: now.kind, ref: page_id, title: proposal.title, content });
        return {
          content: [{ type: "text", text: `Done: "${done.name}" is as it was before your change (version ${done.versionNumber}). Tell the person in one short sentence. If they want something else instead, ask what.` }],
          structuredContent: result(done, now.kind),
        };
      } catch (error) {
        return fail(error);
      }
    },
  );
}
