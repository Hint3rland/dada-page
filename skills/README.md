# Skills

Instructions that teach an agent (Claude, ChatGPT, others) to use Dada Page well. Each folder is one skill in the [Agent Skills](https://agentskills.io/specification) format: a `SKILL.md` with a `name` and a `description`, and optional files beside it.

| Skill | When the agent loads it |
| --- | --- |
| `dada-pages` | Any work with Dada Page: which brick to use, links, versions, comments, privacy, reporting bugs. |
| `dada-project` | Work in a project: what the agent does itself and what it asks, from a new project to upkeep. |
| `dada-web` | A free HTML page: a moodboard, a one-pager, a mockup, a small tool. What a page can do, its data, its versions. |
| `dada-design` | How a page looks: ready blocks and one short file per subject (layout, menus, buttons, forms, data, look, motion, words, own style, check). |
| `dada-deck` | Slides, a deck, a presentation. |
| `dada-doc` | A text document written with people: notes, a brief, a script. |
| `dada-canvas` | The infinite board: brainstorms, UI iterations side by side, rounds of work. |
| `dada-workflow` | AI steps linked from left to right: prompts, models, settings, results, and what to run again. |
| `dada-sheet` | The shared table: typed columns, shared tags, table, kanban and timeline views. |
| `dada-technique` | The team's Skills: keeping a way of making something for the whole team, stage by stage, and using it again in another project. |

## How a skill is built

- `SKILL.md` is short: what is always true, and a table that says which file to read, and when. An agent reads it whole.
- `references/` holds one file per subject, 60 lines or so, each one linked from `SKILL.md` and never from another file only. An agent reads the two or three it needs.
- Defaults rather than lists of options, and the mistakes agents really make rather than what they already know.

`dada-design` draws on open work, in our own words: [Web Interface Guidelines](https://github.com/vercel-labs/web-interface-guidelines) (MIT), [emilkowalski/skills](https://github.com/emilkowalski/skills) (MIT), [make-interfaces-feel-better](https://jakub.kr/writing/details-that-make-interfaces-feel-better) (MIT), [Impeccable](https://github.com/pbakaus/impeccable) (Apache 2.0) and [Taste Skill](https://github.com/Leonxlnx/taste-skill) (MIT).

## How agents get them

The [connector](../connector/README.md) serves this folder three ways, because hosts do not all read skills the same way yet (December 2026):

1. **Skills over MCP** (the official `io.modelcontextprotocol/skills` extension, SEP-2640). Hosts that support it list the skills and load one when it fits. Claude Code supports it; Claude (claude.ai, Desktop) has it in beta since late November 2026.
2. **A `read_guide` tool and the server instructions.** Every host sees tools, so the instructions tell the agent to call `read_guide` before its first page, deck or document. This is what makes the skills work in ChatGPT and in hosts without the extension.
3. **As files.** The folder can be copied into a ChatGPT plugin, a Claude plugin or `~/.claude/skills/` as is.

Edit a skill here and every path picks up the change at the next connector restart.
