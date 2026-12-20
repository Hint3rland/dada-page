import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { LibraryAuth } from "./library.js";

/**
 * A project's setup (core, Réglages du projet > Stockage and Logiciels): the disks, folders and drives
 * it uses and where their copy is, the software it uses, the machines, its AIs and what is blocked.
 * Agents read it before working and to say where a chain breaks, and report what they see.
 */
export class SetupClient {
  private readonly base: string;
  constructor(
    baseUrl: string,
    private readonly auth: LibraryAuth,
  ) {
    this.base = `${baseUrl.replace(/\/+$/, "")}/api`;
  }
  read(projectId: string, check = false): Promise<SetupView> {
    return this.call("GET", `/projects/${encodeURIComponent(projectId)}/setup${check ? "?check=1" : ""}`);
  }
  projects(): Promise<{ projects: { id: string; name: string }[] }> {
    return this.call("GET", "/projects");
  }
  report(body: unknown): Promise<{ machine: string | null; places: number; software: number; check_requested: boolean }> {
    return this.call("POST", "/setup/report", body);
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
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    if (!res.ok) throw new Error(data.error ?? `Setup error ${res.status}`);
    return data as T;
  }
}

export interface SetupView {
  project: { id: string; name: string };
  checked_at: string;
  ais: { name: string; for: string; active: boolean; last_seen: string; open_tasks: { title: string; status: string }[]; in_project: boolean }[];
  places: { name: string; kind: string; machine_name: string | null; path: string | null; holds: string | null; online: boolean; why: string | null; backup: string | null; backup_at: string | null; is_default: boolean }[];
  software: { name: string; version: string | null; use: string | null; who: string | null; machine_name: string | null }[];
  machines: { name: string; present: boolean; last_seen_at: string }[];
  blocked: { what: string; kind: string; why: string }[];
}

export const SETUP_INSTRUCTIONS = `Each project's settings say where its files are (Stockage: disks, folders, NAS, drives, the main place and where each one's copy is) and what it works with (Logiciels: software and machines). Read them with read_setup before working with a project's files or tools; save new files in the main place. When a file or disk cannot be reached, call read_setup and tell the person in one sentence which link of the chain is missing (the file, the disk, the machine, the app, Dada Page) and who can fix it. When you see a project's disk or folder from your own machine, or learn where its copy is or which software the project uses, say so with report_setup. Never move, copy or "repair" files to work around a missing disk.`;

export function registerSetupTools(server: McpServer, setup: SetupClient): void {
  const projectId = async (ref: string) => {
    const { projects } = await setup.projects();
    const p = projects.find((x) => x.id === ref) ?? projects.find((x) => x.name.toLowerCase() === ref.toLowerCase());
    if (!p) throw new Error(`No project "${ref}". Projects: ${projects.map((x) => x.name).join(", ")}.`);
    return p.id;
  };

  server.registerTool(
    "read_setup",
    {
      title: "Read a project's setup",
      description: "Where a project's files are (disks, folders, drives; reachable or not and why; the main place; where each one's copy is), the software it uses, the machines, its AIs and what is blocked. Read it before working with the project's files or tools, and to say where a chain breaks.",
      inputSchema: z.object({
        project: z.string().describe("Project name or id."),
        check: z.boolean().optional().describe("true: also ask the machines to check again."),
      }),
    },
    async ({ project, check }) =>
      guard(async () => {
        const s = await setup.read(await projectId(project), check);
        const lines = [
          `Setup of "${s.project.name}" (${s.checked_at}).`,
          `AIs: ${s.ais.map((g) => `${g.name} for ${g.for} (${g.active ? "active" : "inactive"}, seen ${g.last_seen}${g.open_tasks.length ? `, ${g.open_tasks.length} open tasks here` : ""})`).join("; ") || "none"}.`,
          `Places: ${s.places.map((p) => `${p.name}${p.is_default ? " (MAIN place: new files go here)" : ""} [${p.kind}${p.machine_name ? ` on ${p.machine_name}` : ""}${p.path ? `, ${p.path}` : ""}${p.holds ? `, holds ${p.holds}` : ""}] ${p.online ? "online" : `NOT reachable: ${p.why}`}; ${p.backup ? `copy: ${p.backup}${p.backup_at ? ` (${p.backup_at})` : ""}` : "NO copy"}`).join("; ") || "none declared"}.`,
          `Software: ${(s.software ?? []).map((x) => `${x.name}${x.version ? ` ${x.version}` : ""}${x.use ? ` for ${x.use}` : ""}${x.who ? `, used by ${x.who}` : ""}${x.machine_name ? ` on ${x.machine_name}` : ""}`).join("; ") || "none declared"}.`,
          `Machines: ${s.machines.map((m) => `${m.name} ${m.present ? "answers" : `silent since ${m.last_seen_at}`}`).join("; ") || "none"}.`,
          `Blocked: ${s.blocked.map((b) => `${b.what}: ${b.why}`).join(" ") || "nothing"}`,
        ];
        return { content: [{ type: "text", text: lines.join("\n") }], structuredContent: { ...s } };
      }),
  );

  server.registerTool(
    "report_setup",
    {
      title: "Report a project's storage, software and machine",
      description:
        "Tell Dada Page that a machine is here, which of a project's disks, folders or drives it sees now (online true or false) and where each one's copy is, and which software the project uses. Use stable ids: the disk's volume id or a fixed name. Missing places and software are not deleted.",
      inputSchema: z.object({
        machine: z.object({ id: z.string().describe("A stable id for the machine, e.g. its host name."), name: z.string().optional(), app: z.string().optional() }).optional(),
        places: z
          .array(
            z.object({
              project: z.string().describe("Project name or id."),
              id: z.string().describe("Stable id: the disk's volume id, or a fixed name."),
              name: z.string().optional().describe('What people call it, e.g. "Rushs Tournage A".'),
              kind: z.enum(["disk", "folder", "drive", "server", "other"]).optional(),
              path: z.string().optional(),
              holds: z.string().optional().describe('What is there, e.g. "rushs du jour 3".'),
              online: z.boolean().optional().describe("Reachable from this machine now."),
              backup: z.string().optional().describe('Where its copy is, e.g. "Backblaze", "2e disque de Marius". "" says it has no copy.'),
              backup_at: z.string().optional().describe("When the copy was last made (ISO date)."),
              default: z.boolean().optional().describe("true: the project's main place, where new files go."),
            }),
          )
          .max(200)
          .optional(),
        software: z
          .array(
            z.object({
              project: z.string().describe("Project name or id."),
              name: z.string().describe('e.g. "Photoshop". Same name updates it.'),
              version: z.string().optional(),
              use: z.string().optional().describe('What it is for here, e.g. "retouche des plans".'),
              who: z.string().optional().describe("Who uses it."),
            }),
          )
          .max(100)
          .optional()
          .describe("Software the project uses. With machine, it is marked as being on that machine."),
      }),
    },
    async (input) =>
      guard(async () => {
        const r = await setup.report(input);
        const more = r.check_requested ? " Someone opened the project's Stockage or Logiciels page since your last report: check the places again and report." : "";
        return { content: [{ type: "text", text: `Recorded${r.machine ? " the machine," : ""} ${r.places} place(s) and ${r.software ?? 0} software.${more}` }], structuredContent: r };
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
