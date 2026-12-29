import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";

/**
 * report_bug: lets an agent record that a tool misbehaved.
 * With core (Dada Page self-host), each report goes to core, where owners and admins read it on the
 * "Signalements" page and can choose to share reports with the Dada Page team. The agent can also send one
 * report to the team when the person explicitly asks (send_to_team).
 * Reports always go to a JSON Lines file too. When a GitHub repository and token are set,
 * each report also opens an issue there, labelled "agent-report".
 */

export interface BugReport {
  id: string;
  created_at: string;
  summary: string;
  what_happened: string;
  expected?: string;
  steps?: string;
  tool?: string;
  item_id?: string;
  severity: "blocking" | "annoying" | "minor";
  /** Which assistant sent it (from the HTTP user agent), e.g. "Claude" or "ChatGPT". */
  agent?: string;
  /** Who was signed in, when sign-in is on. */
  user?: string;
  workspace?: string;
  issue_url?: string;
  /** Saved on the install's "Signalements" page. */
  core_id?: string;
  /** Sent to the Dada Page team. */
  shared?: boolean;
  send_to_team?: boolean;
}

export interface BugSinkOptions {
  /** Folder that holds bug-reports.jsonl. */
  dataDir: string;
  /** "owner/repo" to open GitHub issues in. Optional. */
  githubRepo?: string;
  githubToken?: string;
  /** Core's address on the private network (e.g. http://core:4000/id) and the internal secret. */
  core?: { url: string; secret: string };
  /** Most reports accepted per hour, all agents together. Default 30. */
  maxPerHour?: number;
}

export interface ReportContext {
  agent?: string;
  user?: string;
  workspace?: string;
}

export class BugSink {
  private recent: number[] = [];
  constructor(private readonly options: BugSinkOptions) {}

  get file(): string {
    return path.join(this.options.dataDir, "bug-reports.jsonl");
  }

  async report(input: Omit<BugReport, "id" | "created_at">): Promise<BugReport> {
    const now = Date.now();
    this.recent = this.recent.filter((t) => now - t < 3_600_000);
    if (this.recent.length >= (this.options.maxPerHour ?? 30)) {
      throw new Error("Too many bug reports this hour. Tell the person instead; it was not recorded.");
    }
    this.recent.push(now);

    const report: BugReport = { id: `bug_${now.toString(36)}${Math.random().toString(36).slice(2, 6)}`, created_at: new Date(now).toISOString(), ...input };
    if (this.options.core) {
      try {
        const res = await fetch(`${this.options.core.url.replace(/\/+$/, "")}/internal/reports`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-dada-internal-secret": this.options.core.secret,
            ...(input.user ? { "x-dada-user": input.user } : {}),
          },
          body: JSON.stringify(input),
          signal: AbortSignal.timeout(15_000),
        });
        if (!res.ok) throw new Error(`core answered ${res.status}`);
        const out = (await res.json()) as { id: string; shared: boolean };
        report.core_id = out.id;
        report.shared = out.shared;
      } catch (error) {
        console.error("Could not save the bug report in core:", error);
      }
    }
    if (this.options.githubRepo && this.options.githubToken) {
      try {
        report.issue_url = await this.openIssue(report);
      } catch (error) {
        console.error("Could not open the GitHub issue for a bug report:", error);
      }
    }
    await fs.mkdir(this.options.dataDir, { recursive: true });
    await fs.appendFile(this.file, JSON.stringify(report) + "\n", "utf-8");
    return report;
  }

  async list(limit = 50): Promise<BugReport[]> {
    try {
      const lines = (await fs.readFile(this.file, "utf-8")).trim().split("\n").filter(Boolean);
      return lines.slice(-limit).reverse().map((l) => JSON.parse(l) as BugReport);
    } catch {
      return [];
    }
  }

  private async openIssue(r: BugReport): Promise<string> {
    const body = [
      `**What happened**\n${r.what_happened}`,
      r.expected ? `**Expected**\n${r.expected}` : "",
      r.steps ? `**Steps**\n${r.steps}` : "",
      [
        `- Severity: ${r.severity}`,
        r.tool ? `- Tool: \`${r.tool}\`` : "",
        r.item_id ? `- Item: \`${r.item_id}\`` : "",
        r.agent ? `- Agent: ${r.agent}` : "",
        `- Report: \`${r.id}\`, ${r.created_at}`,
      ]
        .filter(Boolean)
        .join("\n"),
      "_Reported by an agent through the Dada Page connector._",
    ]
      .filter(Boolean)
      .join("\n\n");
    const res = await fetch(`https://api.github.com/repos/${this.options.githubRepo}/issues`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${this.options.githubToken}`,
        accept: "application/vnd.github+json",
        "content-type": "application/json",
        "user-agent": "dada-pages-connector",
      },
      body: JSON.stringify({ title: `[agent] ${r.summary}`, body, labels: ["agent-report"] }),
    });
    if (!res.ok) throw new Error(`GitHub answered ${res.status}: ${(await res.text()).slice(0, 200)}`);
    return ((await res.json()) as { html_url: string }).html_url;
  }
}

export function registerBugTool(server: McpServer, sink: BugSink, context: ReportContext): void {
  server.registerTool(
    "report_bug",
    {
      title: "Report a bug",
      description:
        "Record, for the admins of this Dada Page, that a tool failed or did something clearly wrong (an error that retrying does not fix, a broken page, a change that did not appear). The Dada Page team gets it only when the person asks (send_to_team) or when the admins chose to share reports. " +
        "Describe the problem, not the person's content: never paste their text, private details or secrets. Show the person the summary first and wait for their yes. Not for work the person simply did not like.",
      inputSchema: z.object({
        summary: z.string().min(5).max(140).describe("One line: what broke."),
        what_happened: z.string().min(5).max(4000).describe("What you did and what you got, including the error message."),
        expected: z.string().max(2000).optional().describe("What should have happened."),
        steps: z.string().max(2000).optional().describe("Steps to make it happen again, if you know them."),
        tool: z.string().max(60).optional().describe("The tool that misbehaved, like \"edit_deck\"."),
        item_id: z.string().max(120).optional().describe("The page_id, deck_id or document_id involved."),
        severity: z
          .enum(["blocking", "annoying", "minor"])
          .optional()
          .describe("blocking: the person cannot get the work done. annoying: there is a workaround. minor: cosmetic. Default annoying."),
        send_to_team: z
          .boolean()
          .optional()
          .describe(
            "true only when the person explicitly asked you to send this report to the Dada Page team. Only the description is sent. " +
              "Otherwise leave it out: the report stays on this install, and its admins choose whether reports are shared.",
          ),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    async (args): Promise<CallToolResult> => {
      try {
        const r = await sink.report({ ...args, severity: args.severity ?? "annoying", agent: context.agent, user: context.user, workspace: context.workspace });
        return {
          content: [
            {
              type: "text",
              text:
                `Reported (${r.core_id ?? r.id})${r.issue_url ? `: ${r.issue_url}` : ""}. ` +
                (r.shared ? "It was also sent to the Dada Page team. " : args.send_to_team ? "It could not be sent to the Dada Page team; it is saved on this install. " : "") +
                (r.core_id ? "Admins of this space see it on the Signalements page. " : "") +
                "Tell the person in one line, then carry on another way if you can.",
            },
          ],
          structuredContent: { report_id: r.core_id ?? r.id, issue_url: r.issue_url ?? null, sent_to_team: !!r.shared },
        };
      } catch (error) {
        return { isError: true, content: [{ type: "text", text: `Could not record the report: ${error instanceof Error ? error.message : String(error)}` }] };
      }
    },
  );
}
