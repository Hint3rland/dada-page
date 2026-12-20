# Skills

Instructions that teach an agent (Claude, ChatGPT, others) to use Dada Page well. Each folder is one skill in the [Agent Skills](https://agentskills.io/specification) format: a `SKILL.md` with a `name` and a `description`, and optional files beside it.

| Skill | When the agent loads it |
| --- | --- |
| `dada-pages` | Any work with Dada Page: which brick to use, links, versions, comments, privacy, reporting bugs. |
| `dada-project` | Work in a project: what the agent does itself and what it asks, from a new project to upkeep. |
| `dada-web` | A free HTML page: a moodboard, a one-pager, a mockup, a small tool. |
| `dada-deck` | Slides, a deck, a presentation. |
| `dada-doc` | A text document written with people: notes, a brief, a script. |
| `dada-canvas` | The infinite board: brainstorms, UI iterations side by side, rounds of work. |
| `dada-sheet` | The shared table: typed columns, shared tags, table, kanban and timeline views. |

Dada Sheet gets its skill when the brick exists.

## How agents get them

The [connector](../connector/README.md) serves this folder three ways, because hosts do not all read skills the same way yet (December 2026):

1. **Skills over MCP** (the official `io.modelcontextprotocol/skills` extension, SEP-2640). Hosts that support it list the skills and load one when it fits. Claude Code supports it; Claude (claude.ai, Desktop) has it in beta since late November 2026.
2. **A `read_guide` tool and the server instructions.** Every host sees tools, so the instructions tell the agent to call `read_guide` before its first page, deck or document. This is what makes the skills work in ChatGPT and in hosts without the extension.
3. **As files.** The folder can be copied into a ChatGPT plugin, a Claude plugin or `~/.claude/skills/` as is.

Edit a skill here and every path picks up the change at the next connector restart.
