import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { LibraryAuth } from "./library.js";

/**
 * Dadaland through Dada Page (core, /id/api/dadaland): images, video, voice, 3D and heavy jobs on the
 * team's Dadaland credits. The team links Dadaland once in Settings > Linked tools; the key stays in
 * Dada Page. Dada Page checks the team's limits and writes each run in a history people can read.
 */
export class DadalandClient {
  private readonly base: string;
  constructor(
    baseUrl: string,
    private readonly auth: LibraryAuth,
  ) {
    this.base = `${baseUrl.replace(/\/+$/, "")}/api`;
  }
  use(tool: string, args: Record<string, unknown>, project?: string): Promise<Record<string, unknown>> {
    return this.call("POST", "/dadaland/use", { tool, arguments: args, project });
  }
  projects(): Promise<{ projects: { id: string; name: string }[] }> {
    return this.call("GET", "/projects");
  }
  private async call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = { accept: "application/json" };
    if (this.auth.personToken) headers.authorization = `Bearer ${this.auth.personToken}`;
    else if (this.auth.internalSecret) {
      headers["x-dada-internal-secret"] = this.auth.internalSecret;
      if (this.auth.user) headers["x-dada-user"] = this.auth.user;
    }
    if (body !== undefined) headers["content-type"] = "application/json";
    const res = await fetch(`${this.base}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const data = (await res.json().catch(() => ({}))) as { error?: string; code?: string };
    if (!res.ok) throw new Error(`${data.code ? `${data.code}: ` : ""}${data.error ?? `Dadaland error ${res.status}`}`);
    return data as T;
  }
}

export const DADALAND_INSTRUCTIONS = `Dadaland makes images, video, voice and 3D, and runs heavy jobs, on the team's Dadaland credits, when the team linked it in Settings > Linked tools. Use the tool dadaland: get_balance first (it shows the team's limits too), its own list_techniques or list_models to choose (not the team's Skills), dry_run: true for the price, then the run with the project it is for, then get_run until it is done. Put the results in the project with add_media or add_file (the result's https address, origin "Dadaland"). A run above the team's limit per task is refused with ASK_PERSON: tell the person the price and let them decide; never split a job to stay under the limit. Every run is written in the team's history with the project and your name.`;

export function registerDadalandTools(server: McpServer, dadaland: DadalandClient): void {
  const projectId = async (ref: string) => {
    const { projects } = await dadaland.projects();
    const p = projects.find((x) => x.id === ref) ?? projects.find((x) => x.name.toLowerCase() === ref.toLowerCase());
    if (!p) throw new Error(`No project "${ref}". Projects: ${projects.map((x) => x.name).join(", ")}.`);
    return p.id;
  };

  server.registerTool(
    "dadaland",
    {
      title: "Use Dadaland",
      description:
        "Run a Dadaland tool on the team's credits, through Dada Page. Spending: generate, run_technique, run_workflow, edit_image, erase_objects, remove_background (pass project; dry_run: true gives the price). Follow: get_run, cancel_run. Free: get_balance, list_techniques, get_technique, get_workflow (one workflow by its id, to copy it here), list_models, get_model_settings, list_node_types, read_guide, select_objects, upload_image, create_upload_url, complete_upload, list_uploads, list_generations. arguments are the Dadaland tool's own arguments.",
      inputSchema: z.object({
        tool: z.string().describe('The Dadaland tool, e.g. "run_technique".'),
        arguments: z.record(z.string(), z.unknown()).optional().describe("Its arguments, as in Dadaland."),
        project: z.string().optional().describe("Project name or id the run is for: it shows in the team's history."),
      }),
      annotations: { openWorldHint: true },
    },
    async ({ tool, arguments: args, project }) => {
      try {
        const out = await dadaland.use(tool, args ?? {}, project ? await projectId(project) : undefined);
        return { content: [{ type: "text", text: JSON.stringify(out) }], structuredContent: out };
      } catch (error) {
        return { isError: true, content: [{ type: "text", text: `Dadaland: ${error instanceof Error ? error.message : String(error)}` }] } satisfies CallToolResult;
      }
    },
  );
}
