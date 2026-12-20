import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { LibraryAuth } from "./library.js";

/**
 * Files found from Dada without being moved (core, Réglages > Outils reliés): Google Drive files the person
 * picked, and the notes their Obsidian plugin sends. Private to that person: the agent sees only theirs.
 */
export class SourceClient {
  private readonly base: string;
  constructor(
    baseUrl: string,
    private readonly auth: LibraryAuth,
  ) {
    this.base = `${baseUrl.replace(/\/+$/, "")}/api`;
  }
  search(q: string, limit = 10): Promise<{ results: SourceHit[] }> {
    return this.call("GET", `/sources/search?q=${encodeURIComponent(q)}&limit=${limit}`);
  }
  read(id: string): Promise<SourceHit & { text: string }> {
    return this.call("GET", `/sources/${encodeURIComponent(id)}`);
  }
  connections(): Promise<{ connections: { provider: string; account: string; status: string; projects: string[]; indexed: number }[]; drive_available: boolean }> {
    return this.call("GET", "/connections");
  }
  private async call<T>(method: string, path: string): Promise<T> {
    const headers: Record<string, string> = { accept: "application/json" };
    if (this.auth.personToken) headers.authorization = `Bearer ${this.auth.personToken}`;
    else if (this.auth.internalSecret) {
      headers["x-dada-internal-secret"] = this.auth.internalSecret;
      if (this.auth.user) headers["x-dada-user"] = this.auth.user;
    }
    const res = await fetch(`${this.base}${path}`, { method, headers });
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    if (!res.ok) throw new Error(data.error ?? `Sources error ${res.status}`);
    return data as T;
  }
}

export interface SourceHit {
  id: string;
  title: string;
  from: "Google Drive" | "Obsidian";
  path: string | null;
  url: string | null;
  tags: string[];
  modified_at: string | null;
  snippet?: string;
}

export const SOURCE_INSTRUCTIONS = `The person may have linked outside tools in Dada Page (Réglages > Outils reliés): Google Drive files they picked and the notes of their Obsidian vault can be found without moving them. Use search_sources when the person refers to their notes, their Drive or something written outside Dada, then read_source for the full text. Quote the source's title and link when you use it. You cannot link a tool yourself: if nothing is linked, tell the person in one sentence to do it in Réglages > Outils reliés. Never copy a whole note into a page unless asked.`;

export function registerSourceTools(server: McpServer, sources: SourceClient): void {
  server.registerTool(
    "search_sources",
    {
      title: "Search my Drive files and notes",
      description:
        "Find text in the person's linked outside tools: the Google Drive files they picked and their Obsidian notes (Réglages > Outils reliés). Words must all appear; #tag finds Obsidian tags. Returns titles, where they come from, a passage and the id for read_source. Without q: what is linked.",
      inputSchema: z.object({
        q: z.string().max(200).optional().describe('Words to find, e.g. "repérage lac" or "#brume".'),
        limit: z.number().int().min(1).max(50).optional(),
      }),
    },
    async ({ q, limit }) =>
      guard(async () => {
        if (!q?.trim()) {
          const c = await sources.connections();
          const lines = c.connections.map((x) => `${x.provider === "google-drive" ? "Google Drive" : "Obsidian"} ${x.account} (${x.status}${x.indexed ? `, ${x.indexed} files to find` : ""}${x.projects.length ? `, used by ${x.projects.join(", ")}` : ""})`);
          return { content: [{ type: "text", text: lines.length ? `Linked: ${lines.join("; ")}.` : "Nothing linked. The person links Google Drive or Obsidian in Réglages > Outils reliés." }], structuredContent: c };
        }
        const r = await sources.search(q, limit ?? 10);
        const text = r.results.length
          ? r.results.map((x, i) => `${i + 1}. ${x.title} [${x.from}${x.path ? `, ${x.path}` : ""}] id ${x.id}${x.url ? ` ${x.url}` : ""}\n   ${x.snippet ?? ""}`).join("\n")
          : `Nothing found for "${q}" in the linked Drive files and notes.`;
        return { content: [{ type: "text", text }], structuredContent: r };
      }),
  );

  server.registerTool(
    "read_source",
    {
      title: "Read one of my Drive files or notes",
      description: "The full text of a file found with search_sources (a Google Drive file the person picked, or an Obsidian note), as Dada last read it.",
      inputSchema: z.object({ id: z.string().describe("The id from search_sources (src_…).") }),
    },
    async ({ id }) =>
      guard(async () => {
        const s = await sources.read(id);
        return { content: [{ type: "text", text: `${s.title} [${s.from}${s.path ? `, ${s.path}` : ""}]${s.url ? ` ${s.url}` : ""}\n\n${s.text || "(No text: Dada finds this file by its name only.)"}` }], structuredContent: s };
      }),
  );
}

async function guard(fn: () => Promise<CallToolResult>): Promise<CallToolResult> {
  try {
    return await fn();
  } catch (error) {
    return { isError: true, content: [{ type: "text", text: `Dada Page could not do this: ${error instanceof Error ? error.message : String(error)}` }] };
  }
}
