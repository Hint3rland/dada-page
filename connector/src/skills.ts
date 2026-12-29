import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import type { SkillCatalog } from "@modelcontextprotocol/server/ext/skills";
import { loadSkills } from "@modelcontextprotocol/server/ext/skills/node";
import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";

/**
 * The skills in the repository's `skills/` folder, served two ways:
 * - the official Skills over MCP extension (skills/list, skills/get, skill:// resources), for hosts that load skills;
 * - a `read_guide` tool, for every other host (ChatGPT, Claude without the beta): the server instructions tell the agent to call it.
 */
/** Old guide names agents may still ask for (names changed on 13 Dec 2026: Canvas became Web). */
export const GUIDE_ALIASES: Readonly<Record<string, string>> = { "dada-write": "dada-doc" };

export interface Guides {
  catalog: SkillCatalog;
  /** Skill name -> description. */
  index: Map<string, string>;
  /** "<skill>/<file>" -> text. */
  files: Map<string, string>;
}

export async function loadGuides(dir: string): Promise<Guides> {
  const catalog = await loadSkills(dir, {
    cacheHint: { ttlMs: 300_000, cacheScope: "public" },
    onWarning: (w) => console.warn(`Skill problem (${w.path}): ${w.message}`),
  });
  const index = new Map<string, string>();
  const files = new Map<string, string>();
  for (const skill of catalog.entries) {
    const name = String(skill.frontmatter.name);
    index.set(name, String(skill.frontmatter.description ?? ""));
    if (!Array.isArray(skill.resources)) continue;
    for (const r of skill.resources) {
      const rel = r.uri.replace(/^skill:\/\//, "");
      if (!/\.(md|html)$/.test(rel)) continue;
      files.set(rel, await fs.readFile(path.join(dir, rel), "utf-8"));
    }
  }
  return { catalog, index, files };
}

/** Text added to the server instructions, so agents in any host know the guides exist. */
export function guidesInstructions(guides: Guides): string {
  if (!guides.index.size) return "";
  const list = [...guides.index.keys()].join(", ");
  return `Before your first page, deck or document in a conversation, read the guide "dada-pages", then the guide of the brick you use; in a project, also "dada-project". If your app has a skill of that name, load the skill. If not, call read_guide with the name. Guides: ${list}.`;
}

export function registerGuides(server: McpServer, guides: Guides): void {
  if (!guides.index.size) return;
  guides.catalog.attach(server);

  const aliases = Object.keys(GUIDE_ALIASES).filter((old) => guides.index.has(GUIDE_ALIASES[old]!) && !guides.index.has(old));
  const names = [...guides.index.keys(), ...aliases] as [string, ...string[]];
  server.registerTool(
    "read_guide",
    {
      title: "Read a guide",
      description:
        "Read how to use Dada Page well, when your app has no skill of the same name (if it has one, follow the skill). Start with \"dada-pages\", then the brick you use. Guides: " +
        [...guides.index].map(([n, d]) => `${n} (${d.split(" - ")[0].split(".")[0]})`).join("; "),
      inputSchema: z.object({
        name: z.enum(names).describe("The guide's name."),
        file: z.string().optional().describe("A file the guide links to, like \"references/layouts.md\". Omit for the guide itself."),
      }),
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ name: asked, file }): Promise<CallToolResult> => {
      const name = guides.index.has(asked) ? asked : (GUIDE_ALIASES[asked] ?? asked);
      const key = `${name}/${(file ?? "SKILL.md").replace(/^\.?\//, "")}`;
      const text = guides.files.get(key);
      if (text === undefined) {
        const available = [...guides.files.keys()].filter((k) => k.startsWith(`${name}/`)).map((k) => k.slice(name.length + 1));
        return { isError: true, content: [{ type: "text", text: `No file "${file}" in ${name}. Files: ${available.join(", ")}.` }] };
      }
      return { content: [{ type: "text", text: stripFrontmatter(text) }] };
    },
  );
}

function stripFrontmatter(text: string): string {
  return text.replace(/^---\n[\s\S]*?\n---\n+/, "");
}
