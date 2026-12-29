import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { LibraryClient } from "./library.js";

/**
 * Living pages, for the agent: read and change a page's shared data, and answer the questions
 * people sent from a page ("demander à l'agent"). Served by core (/id/api/live).
 */

export const LIVE_INSTRUCTIONS = `Pages can be living: a page saves shared data (votes, sign-ups, a planning) through dada.data and sends questions to you through dada.agent.ask (see the guide "dada-web", section "Living pages"). Use read_page_data to see a page's data, write_page_data to change it (the page updates by itself), check_page_requests to find questions waiting for you, and answer_page_request to reply (the answer shows on the page). When the person asks you to look at their pages or what is waiting, call check_page_requests.`;

interface DataItem {
  key: string;
  scope: "shared" | "mine" | "private";
  value: unknown;
  owner: { id: string; name: string } | null;
  updated_by: { name: string; agent: boolean };
  updated_at: string;
  seq: number;
}

interface PageRequest {
  id: string;
  page: string;
  text: string;
  context: unknown;
  status: "open" | "answered";
  answer: string | null;
  from: { name: string };
  created_at: string;
}

const pageId = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/).describe("The page's page_id (from publish_page or list_pages).");
const scope = z
  .enum(["shared", "mine", "private"])
  .optional()
  .describe('"shared" (default): one value for everyone. "mine": your own person\'s value among everyone\'s. "private": only your person sees it.');

function short(value: unknown): string {
  const text = JSON.stringify(value);
  return text.length > 300 ? `${text.slice(0, 300)}…` : text;
}

function itemLine(i: DataItem): string {
  const who = i.owner ? ` (${i.scope} of ${i.owner.name})` : i.scope === "shared" ? "" : ` (${i.scope})`;
  const by = i.updated_by.agent ? `${i.updated_by.name}'s agent` : i.updated_by.name;
  return `- ${i.key}${who} = ${short(i.value)}  [by ${by}, ${i.updated_at}]`;
}

function requestLine(r: PageRequest): string {
  const context = r.context === null || r.context === undefined ? "" : ` context ${short(r.context)}`;
  return `- [request_id ${r.id}] page_id ${r.page}, from ${r.from.name}, ${r.created_at}: "${r.text}"${context}`;
}

export function registerLiveTools(server: McpServer, library: LibraryClient): void {
  server.registerTool(
    "read_page_data",
    {
      title: "Read a page's data",
      description: "Read the data a living page saved (votes, answers, lists...) and the questions people sent from it.",
      inputSchema: z.object({
        page_id: pageId,
        prefix: z.string().max(128).optional().describe("Only keys starting with this."),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ page_id, prefix }) =>
      guard(async () => {
        const q = prefix ? `?prefix=${encodeURIComponent(prefix)}` : "";
        const data = await library.live<{ items: DataItem[]; seq: number }>("GET", `/pages/${page_id}/data${q}`);
        const requests = await library.live<{ requests: PageRequest[] }>("GET", `/pages/${page_id}/requests?all=1`);
        const open = requests.requests.filter((r) => r.status === "open");
        const text = [
          data.items.length ? `Data (${data.items.length} values):\n${data.items.map(itemLine).join("\n")}` : "No data saved on this page yet.",
          open.length ? `Questions waiting for an answer:\n${open.map(requestLine).join("\n")}` : "No question waiting.",
        ].join("\n\n");
        return { content: [{ type: "text", text }], structuredContent: { items: data.items, requests: requests.requests } };
      }),
  );

  server.registerTool(
    "write_page_data",
    {
      title: "Change a page's data",
      description:
        "Set (or delete) one value in a living page's data. People who have the page open see the change within seconds. Values are JSON, at most 64 KB.",
      inputSchema: z.object({
        page_id: pageId,
        key: z.string().regex(/^[A-Za-z0-9_.:\-/]{1,128}$/).describe("The key the page uses, e.g. \"options\"."),
        value: z
          .union([z.string(), z.number(), z.boolean(), z.null(), z.array(z.unknown()), z.record(z.string(), z.unknown())])
          .optional()
          .describe("The new value (any JSON). Omit with delete: true."),
        scope,
        delete: z.boolean().optional().describe("true: remove the value instead."),
      }),
    },
    async ({ page_id, key, value, scope: s, delete: remove }) =>
      guard(async () => {
        if (remove) {
          const out = await library.live<{ deleted: boolean }>("POST", `/pages/${page_id}/data/delete`, { key, scope: s });
          return { content: [{ type: "text", text: out.deleted ? `Deleted "${key}".` : `There was no "${key}".` }], structuredContent: out };
        }
        if (value === undefined) throw new Error("Give a value, or delete: true.");
        const item = await library.live<DataItem>("PUT", `/pages/${page_id}/data`, { key, value, scope: s });
        return { content: [{ type: "text", text: `Saved. ${itemLine(item)}` }], structuredContent: { item } };
      }),
  );

  server.registerTool(
    "check_page_requests",
    {
      title: "Questions sent from pages",
      description: "List the questions and tasks people sent to the agent from living pages, that nobody answered yet (oldest first).",
      inputSchema: z.object({ page_id: pageId.optional().describe("Only this page.") }),
      annotations: { readOnlyHint: true },
    },
    async ({ page_id }) =>
      guard(async () => {
        const { requests } = await library.live<{ requests: PageRequest[] }>("GET", `/requests${page_id ? `?page=${page_id}` : ""}`);
        const text = requests.length
          ? `${requests.length} waiting:\n${requests.map(requestLine).join("\n")}\n\nDo what each asks (read_page_data, write_page_data, or publish a new version), then answer_page_request. If it asks for more than that, ask the person you work for first.`
          : "No question waiting.";
        return { content: [{ type: "text", text }], structuredContent: { requests } };
      }),
  );

  server.registerTool(
    "answer_page_request",
    {
      title: "Answer a question from a page",
      description: "Answer a question sent from a page. The person sees the answer on the page. Say what you did, in their language, briefly.",
      inputSchema: z.object({
        request_id: z.string().regex(/^req_[A-Za-z0-9]{1,40}$/),
        answer: z.string().min(1).max(20000),
      }),
    },
    async ({ request_id, answer }) =>
      guard(async () => {
        const r = await library.live<PageRequest>("POST", `/requests/${request_id}/answer`, { answer });
        return { content: [{ type: "text", text: `Answered. The page shows it to ${r.from.name}.` }], structuredContent: { request: r } };
      }),
  );
}

async function guard(fn: () => Promise<CallToolResult>): Promise<CallToolResult> {
  try {
    return await fn();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { isError: true, content: [{ type: "text", text: `Dada Page could not do this: ${message}` }] };
  }
}
