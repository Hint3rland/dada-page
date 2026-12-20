import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import type { LibraryClient } from "./library.js";
import { checkRules, withNote } from "./rule-checks.js";
import { afterWork } from "./reminders.js";

/**
 * Dada Write runs its own MCP server (with live collaboration). The bridge makes
 * its tools part of this connector, so people add one address in Claude or ChatGPT
 * and get pages, decks and documents together.
 *
 * Each call opens a short connection to Write and forwards the tool call as is:
 * Write checks the arguments and does the work.
 */

interface RemoteTool {
  name: string;
  title?: string;
  description?: string;
  inputSchema: Record<string, unknown>;
  annotations?: Record<string, unknown>;
}

export interface WriteCaller {
  /** Forwarded so Write can name the agent ("Claude", "ChatGPT") next to its edits. */
  userAgent?: string;
  /** The signed-in person, when sign-in is on. Write shows it and will use it for access. */
  user?: string;
}

/** Write tools that change a document: each is followed by a version in the team's git history. */
const CHANGES = new Set(["create_document", "add_content", "replace_block", "delete_blocks", "rename_document", "add_page", "rename_page", "delete_page", "accept_suggestion", "reject_suggestion"]);

export class WriteBridge {
  private cached: RemoteTool[] | null = null;
  private lastTry = 0;

  constructor(private readonly url: URL) {}

  /** Write's tools. Cached once found; while Write is unreachable, tried again at most every 30 s. */
  async tools(): Promise<RemoteTool[]> {
    if (this.cached) return this.cached;
    if (Date.now() - this.lastTry < 30_000) return [];
    this.lastTry = Date.now();
    try {
      const listed = await this.withClient({}, (c) => c.listTools());
      this.cached = listed.tools as RemoteTool[];
      return this.cached;
    } catch (error) {
      console.warn(`Dada Doc is not reachable at ${this.url} (${error instanceof Error ? error.message : error}). Its tools are hidden for now.`);
      return [];
    }
  }

  async call(name: string, args: Record<string, unknown>, caller: WriteCaller): Promise<CallToolResult> {
    return (await this.withClient(caller, (c) => c.callTool({ name, arguments: args }))) as CallToolResult;
  }

  /**
   * The whole document as Markdown (every page), for the version history.
   * Returns null when Write cannot read it.
   */
  async snapshot(documentId: string, caller: WriteCaller): Promise<{ title: string; markdown: string } | null> {
    type View = { title?: string; pages?: { id: string; title: string }[]; page?: { id: string; title: string }; markdown?: string };
    const read = async (pageId?: string) => {
      const r = await this.call("read_document", { document_id: documentId, ...(pageId ? { page_id: pageId } : {}) }, caller);
      return r.isError ? null : ((r.structuredContent ?? null) as View | null);
    };
    const first = await read();
    if (!first) return null;
    const parts: string[] = [];
    for (const p of first.pages ?? [first.page!].filter(Boolean)) {
      const view = p.id === first.page?.id ? first : await read(p.id);
      if (view) parts.push(`## ${p.title}\n\n${(view.markdown ?? "").trim()}\n`);
    }
    return { title: first.title || "Sans titre", markdown: `# ${first.title || "Sans titre"}\n\n${parts.join("\n")}` };
  }

  register(server: McpServer, tools: RemoteTool[], caller: WriteCaller, onChange?: (documentId: string) => Promise<void>, library?: LibraryClient): void {
    for (const tool of tools) {
      // With projects on, a new document can be filed in a project and tied to a task, like pages, decks and sheets.
      const filing = tool.name === "create_document" && !!library;
      const schema = filing ? withFiling(tool.inputSchema) : tool.inputSchema;
      server.registerTool(
        tool.name,
        {
          title: tool.title,
          description: tool.description,
          inputSchema: passthrough(schema),
          annotations: tool.annotations,
        },
        async (args: unknown): Promise<CallToolResult> => {
          try {
            const { folder, task_id, checks, question_id, ...input } = (args ?? {}) as Record<string, unknown>;
            // A new document is a publication: the team's and the project's rules are checked first.
            const ruleNote = filing
              ? await checkRules(library, {
                  moment: "publish",
                  title: String(input.title ?? "Sans titre"),
                  folder: typeof folder === "string" ? folder : undefined,
                  task_id: typeof task_id === "string" ? task_id : undefined,
                  checks: Array.isArray(checks) ? (checks as { rule: string; status: string; note?: string }[]) : undefined,
                  question_id: typeof question_id === "string" ? question_id : undefined,
                })
              : "";
            if (!filing) {
              if (checks !== undefined) input.checks = checks;
              if (question_id !== undefined) input.question_id = question_id;
              if (folder !== undefined) input.folder = folder;
              if (task_id !== undefined) input.task_id = task_id;
            }
            let result = await this.call(tool.name, input, caller);
            if (filing && !result.isError) result = withNote(await fileDocument(library!, result, String(input.title ?? ""), folder, task_id), ruleNote);
            if (onChange && !result.isError && CHANGES.has(tool.name)) {
              const id = (input.document_id ?? (result.structuredContent as { document_id?: unknown } | undefined)?.document_id) as string | undefined;
              // Versions are best effort: the edit already happened.
              if (id) await onChange(id).catch((e) => console.error("write version:", e instanceof Error ? e.message : e));
            }
            return result;
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            return { isError: true, content: [{ type: "text", text: `Dada Doc could not do this: ${message}` }] };
          }
        },
      );
    }
  }

  private async withClient<T>(caller: WriteCaller, fn: (c: Client) => Promise<T>): Promise<T> {
    const headers: Record<string, string> = {};
    if (caller.userAgent) headers["user-agent"] = caller.userAgent;
    if (caller.user) headers["x-dada-user"] = caller.user;
    const client = new Client({ name: "dada-pages-connector", version: "0.0.2" });
    await client.connect(new StreamableHTTPClientTransport(this.url, { requestInit: { headers } }));
    try {
      return await fn(client);
    } finally {
      await client.close().catch(() => {});
    }
  }
}

/** create_document's schema plus `folder` and `task_id`. */
function withFiling(schema: Record<string, unknown>): Record<string, unknown> {
  const properties = (schema.properties ?? {}) as Record<string, unknown>;
  return {
    ...schema,
    properties: {
      ...properties,
      folder: { type: "string", description: 'Where to file it: a project or folder path such as "Nuit Blanche/Écriture", or a folder id. Omit to leave it outside any project.' },
      task_id: { type: "string", description: "The task this work is for (see list_tasks)." },
      checks: {
        type: "array",
        description: "Your answer to each rule of the team and the project for publishing. Leave out the first time: the tool lists the rules.",
        items: {
          type: "object",
          properties: {
            rule: { type: "string", description: "The rule's id, as Dada Page gives it." },
            status: { type: "string", enum: ["ok", "fixed", "na", "blocked"] },
            note: { type: "string", description: 'Required for "na" and "blocked": why, in one sentence.' },
          },
          required: ["rule", "status"],
        },
      },
      question_id: { type: "string", description: 'After a person answered "go on this once" to a rule question: its id.' },
    },
  };
}

/** Files a new document in its project and adds the board reminder. Best effort: the document exists already. */
async function fileDocument(library: LibraryClient, result: CallToolResult, title: string, folder: unknown, taskId: unknown): Promise<CallToolResult> {
  const id = (result.structuredContent as { document_id?: unknown } | undefined)?.document_id;
  if (typeof id !== "string") return result;
  let note = "";
  try {
    let path: string[] = [];
    if (typeof folder === "string" && folder.trim()) {
      const entry = await library.fileItem({ kind: "write", ref: id, title: title || "Sans titre", folder: folder.trim() });
      path = entry.path;
      note = ` Filed in ${path.join(" / ")}.`;
    }
    note += await afterWork(library, { kind: "write", ref: id, title: title || "Sans titre", path, task_id: typeof taskId === "string" ? taskId : undefined });
  } catch (error) {
    note = ` It was created but not filed (${error instanceof Error ? error.message : String(error)}). Use list_folders, then move_to_folder.`;
  }
  if (!note) return result;
  const [first, ...rest] = result.content ?? [];
  return first?.type === "text" ? { ...result, content: [{ ...first, text: first.text + note }, ...rest] } : { ...result, content: [...(result.content ?? []), { type: "text", text: note.trim() }] };
}

/**
 * A schema that advertises Write's own JSON Schema and lets every value through:
 * Write validates the arguments itself, so its error messages reach the agent unchanged.
 */
function passthrough(jsonSchema: Record<string, unknown>) {
  return {
    "~standard": {
      version: 1 as const,
      vendor: "dada-pages",
      validate: (value: unknown) => ({ value: value as Record<string, unknown> }),
      jsonSchema: { input: () => jsonSchema, output: () => jsonSchema },
    },
  };
}
