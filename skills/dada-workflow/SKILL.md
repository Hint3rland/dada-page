---
name: dada-workflow
description: Work on a Dada Workflow, AI steps linked from left to right in Dada Page (prompts, pictures, models, settings, results), with create_canvas (kind "workflow"), read_canvas and edit_canvas - show a team how an image or a video is made, change one step, copy a workflow from Dadaland, know what to run again.
---

# Dada Workflow

A workflow shows how something is made with AI: what people give, what each model does with it, what came out. People open it, read a prompt, change it, and comment on a step. Dada Page runs nothing by itself: you run the steps with your own tools, then write what came out.

Use one when a result took several steps that feed each other. For a board of ideas, use a Canvas. To keep a way of making something for other projects, use the Skills page (`dada-technique`).

## The way to work

1. **Create or read.** `create_canvas` with `kind: "workflow"`, or `read_canvas` with its `wfl_…` id. Reading gives each step in order, with its prompt, its settings, what it receives, its result, its signature, and the steps to redo.
2. **Change only what is needed** with `edit_canvas`. People may be working on it at the same time. Put all the steps and arrows of a new workflow in one call, with ids you choose ("room", "final"), so the arrows find their steps.
3. **Say what changed**, with the link, and which steps are now to redo.

## Steps and arrows

A step gives one thing: `output` is `text`, `image`, `video`, `audio` or `3d`.

- **Something people give**: `ai: false`, with `text` for words, or `src` (https) for a file.
- **Something an AI makes**: `ai: true`, with `model`, its prompt in `text`, its `settings`, and `result`: `{src}` or `{text}`.

An arrow goes `from` a step `to` an AI step. A prompt written in its own step is linked too: leave the AI step's `text` empty then. When a step has several inputs, name each one with `port` ("prompt", "image"). When their order counts, number them ("image 1", "image 2").

Leave out `x` and `y`: each step is placed right of what it receives. Short titles that say what the step is for ("Photo of the room", "Final image"), not the name of the tool.

```json
{"canvas_id": "wfl_…", "changes": [
  {"action": "add", "id": "room", "type": "step", "title": "Photo of the room", "output": "image", "ai": false, "src": "https://…/room.jpg"},
  {"action": "add", "id": "ask", "type": "step", "title": "Request", "output": "text", "ai": false, "text": "Paint the walls sage green."},
  {"action": "add", "id": "final", "type": "step", "title": "Final image", "output": "image", "ai": true, "model": "nano-banana-pro", "settings": {"ratio": "4:3"}},
  {"action": "add", "type": "arrow", "from": "ask", "to": "final", "port": "prompt"},
  {"action": "add", "type": "arrow", "from": "room", "to": "final", "port": "image 1"}
]}
```

## To redo

Dada Page marks a step "to redo" when its prompt, model, settings or inputs changed since its result, and every AI step after it. Moving or renaming a step marks nothing. Never tell the person a workflow is up to date without reading this list.

To run a step again:

1. `read_canvas` and keep the step's `signature`.
2. Run it with your tools. If it costs something, tell the person the price and wait for their yes.
3. `edit_canvas`, `update` the step with `result: {src or text, made: <the signature>}`. If someone changed the step while you worked, it stays "to redo": that is right, say so.

A run that failed: leave the last result as it is.

## Copying a workflow from Dadaland

With the tool `dadaland` (`get_workflow`, `{"workflow_id": "…"}`) or the Dadaland connector itself. Ask the person which one: you need its id.

| In Dadaland | Here |
| --- | --- |
| `upload` | A step people give: `output` from `mediaType` (or from the port its wire leaves), `src` from its address |
| `textPrompt` | A step people give, `output: "text"`, `text` from `config.text` |
| `assetResult` | No step: it shows the result of the step before it |
| `router` | No step: link what enters it to what it feeds |
| Any other node | An AI step: `model`, `text` from `config.prompt`, and the rest of `config` in `settings`, with `node` for the node's type |
| A wire | An arrow, `port` from the input it enters. Several wires in one input: number them in order |
| `outputs` | Each step's `result` |

- A prompt that comes through a wire wins over `config.prompt`, which may hold an old text: leave `text` empty.
- Leave out empty settings, and sizes of the node on the screen.
- `truncated: true`: some nodes came shortened. Call again with `focus_node_ids` (20 at most) until you have them all. Say what you could not copy.
- Then read the copy back and count: every node that is not an `assetResult` or a `router` is a step, every wire between them an arrow.

The copy and the original do not follow each other. Say it once.

## Who sees it

The members and guests of its project. A workflow has no public link, because it shows the team's prompts. It exports as Markdown.
