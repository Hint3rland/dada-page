import { z } from "zod";
import type { LibraryClient } from "./library.js";

/**
 * Rule checks, agent side. Before an agent publishes, takes a task or hands one back, it answers the
 * checklist that the team's and the project's skills set for that moment (sections "Avant de publier",
 * "En prenant une tâche", "En rendant une tâche"). Dada Page refuses the action until every line has an
 * answer. A line the agent cannot follow ("blocked") holds the action and asks a person, who picks:
 * update the rule, go on this once (out of rule, kept in the history), or stop.
 */
export const RULE_INSTRUCTIONS = `Before you publish (a page, a deck, a document, a new version), take a task or hand one back, Dada Page checks the rules: the team's and the project's skills can list what must be true at that moment. Pass checks: one answer per rule, by its id: "ok" (followed), "fixed" (it was missing, you added it), "na" (does not apply here: say why in note) or "blocked" (the rule is missing, unclear or cannot be followed here: say why in note). The tool tells you the rules when an answer is missing.
Never answer "ok" for something you did not do. Always write down what you used: your own model (exact name and version) and effort level, every other AI model (name, version, date), every software (name and version), the prompts and the code, when the rules ask for it.
A "blocked" line holds the action and asks a person in Dada Page. Give the person the question link. Then: "go on this once": do the same call again with question_id; "update the rule": propose the change with propose_skill, then do the call again following the new rule; "stop": do not do it.`;

export const checksField = z
  .array(
    z.object({
      rule: z.string().describe("The rule's id, as Dada Page gives it (e-… for the team's, p-… for the project's)."),
      status: z.enum(["ok", "fixed", "na", "blocked"]),
      note: z.string().max(1000).optional().describe('Required for "na" and "blocked": why, in one sentence.'),
    }),
  )
  .optional()
  .describe("Your answer to each rule of the team and the project for this moment. Leave out the first time: the tool lists the rules.");
export const questionField = z.string().optional().describe("After a person answered \"go on this once\" to a rule question: its id.");

export type Moment = "publish" | "take" | "hand";

interface RuleJson {
  id: string;
  text: string;
  source: "team" | "project" | "dada";
}
interface CheckJson {
  result?: "pass" | "missing" | "held" | "stop";
  rules?: RuleJson[];
  missing?: RuleJson[];
  unknown?: string[];
  out_of_rule?: boolean;
  question?: { id: string; status: string; status_label: string; decided_by: string | null; decided_note: string; link: string };
}

const what: Record<Moment, string> = { publish: "Not published", take: "Task not taken", hand: "Task not handed back" };

/**
 * Checks the rules before an action. Returns "" (or a short note to add to the result) when the agent may
 * go on; throws an Error whose message tells the agent what to do otherwise. Without a library, nothing to check.
 */
export async function checkRules(
  library: LibraryClient | undefined,
  input: {
    moment: Moment;
    title: string;
    ref?: string;
    folder?: string | null;
    project?: string;
    task_id?: string;
    checks?: { rule: string; status: string; note?: string }[];
    question_id?: string;
    /** What Dada Page's own checks found on a page (menu of tabs, theme), with what to do about each. */
    found?: { rule: string; note: string; fix: string }[];
  },
): Promise<string> {
  // Without a library (or with a stand-in that has no rule checks), nothing to check.
  if (!library || typeof library.coreWithStatus !== "function") return "";
  const { status, data } = await library.coreWithStatus<CheckJson>("POST", "/rule-checks", { ...input, folder: input.folder ?? undefined, checks: input.checks ?? [], found: (input.found ?? []).map(({ rule, note }) => ({ rule, note })) });
  if (status === 404 && !data.result) return ""; // An older Dada Page without rule checks.
  if (status >= 400 && !data.result) throw new Error(data.error ?? `rule check error ${status}`);
  const line = (r: RuleJson) => `- [${r.id}] (${r.source}) ${r.text}`;
  const found = input.found ?? [];
  const fixes = found.length ? `\nDada Page found on the page:\n${found.map((f) => `- ${f.fix}`).join("\n")}\n` : "";
  switch (data.result) {
    case "pass":
      return data.out_of_rule
        ? ` Done out of rule, as ${data.question?.decided_by ?? "a person"} allowed once${data.question?.decided_note ? ` ("${data.question.decided_note}")` : ""}: it is in the history.`
        : "";
    case "missing":
      throw new Error(
        `${what[input.moment]}: answer each rule first, in checks (ok, fixed, na with a note, blocked with a note).\n${(data.missing ?? []).map(line).join("\n")}` +
          (data.unknown?.length ? `\nUnknown rule ids: ${data.unknown.join(", ")}. The rules are:\n${(data.rules ?? []).map(line).join("\n")}` : ""),
      );
    case "held":
      throw new Error(
        `${what[input.moment]}: a rule blocks, so a person must decide.${fixes}` +
          (found.length
            ? `Best: fix the page and publish again (without question_id). If the person wants it as it is, give them this link: ${library.link(data.question!.link)} . A team admin chooses: ${found.some((f) => f.rule === "d-theme") ? "update the project's theme to this look" : "make real tabs (a set)"}, go on this once, or stop. When they answer, do the same call again with question_id "${data.question!.id}".`
            : `Give them this link: ${library.link(data.question!.link)} . They will choose: update the rule, go on this once, or stop. When they answer, do the same call again with question_id "${data.question!.id}".`),
      );
    case "stop":
      throw new Error(
        data.question?.status === "rule" && found.some((f) => f.rule === "d-theme")
          ? `${what[input.moment]}: ${data.question.decided_by} wants the project's theme updated to this look. Make a theme from the page's colours and fonts with save_theme, ask them to apply it to the project in Réglages > Thèmes, then make the page use var(--theme-*) and publish again (without question_id).${data.question.decided_note ? ` Their note: "${data.question.decided_note}".` : ""}`
          : data.question?.status === "rule" && found.length
          ? `${what[input.moment]}: ${data.question.decided_by} wants real tabs. Publish each tab as its own page in the same folder, call make_set on the folder, and remove the menu from the pages.${data.question.decided_note ? ` Their note: "${data.question.decided_note}".` : ""}`
          : data.question?.status === "rule"
          ? `${what[input.moment]}: ${data.question.decided_by} wants the rule updated first. Propose the change with propose_skill, then do the call again following the new rule (without question_id).${data.question.decided_note ? ` Their note: "${data.question.decided_note}".` : ""}`
          : `${what[input.moment]}: ${data.question?.decided_by ?? "a person"} said not to go on.${data.question?.decided_note ? ` Their note: "${data.question.decided_note}".` : ""}`,
      );
    default:
      return "";
  }
}

/** Adds the rule check's note to a tool result's first text. */
export function withNote<T extends { content?: unknown[] }>(result: T, note: string): T {
  if (!note || !Array.isArray(result.content)) return result;
  const [first, ...rest] = result.content as { type: string; text?: string }[];
  if (!first || first.type !== "text") return result;
  return { ...result, content: [{ ...first, text: `${first.text ?? ""}${note}` }, ...rest] };
}
