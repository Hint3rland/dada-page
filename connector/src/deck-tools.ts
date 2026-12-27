import type { LibraryClient } from "./library.js";
import { fileAfterPublish, folderField, whyCannotAdd } from "./library-tools.js";
import { findTwin, newPageField, twinMessage } from "./duplicates.js";
import { workingOn } from "./presence.js";
import { checkRules, checksField, questionField, withNote } from "./rule-checks.js";
import { askedForField, startingPoint } from "./small-changes.js";
import { proposeChange } from "./work-tools.js";
import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import {
  applyOps,
  GENERATOR,
  extractDeck,
  LANGS,
  LAYOUTS,
  normalizeDeck,
  outline,
  renderDeck,
  THEMES,
  type Deck,
  type DeckInput,
  type DeckOp,
} from "../../deck/src/index.js";
import type { ArtifactServerClient, CommentSummary, PublishResult } from "./artifact-server.js";
import { deckAssets, deckThemeFrom, type ThemeClient } from "./themes.js";

/**
 * Dada Deck tools: the agent writes a deck as data, the connector turns it
 * into one HTML page and publishes it as a page on artifact-server.
 * The page carries its own data, so a later conversation can read it back and edit it.
 */

export const DECK_INSTRUCTIONS = `Dada Deck makes slide decks. Use create_deck instead of publish_page when someone asks for slides, a deck or a presentation.
Write the deck as data (slides with a layout and short text), not as HTML. Layouts: title, section, bullets, columns, quote, stat, image, image_text, html (free HTML, sizes in cqw where 100cqw is the slide width).
Keep slides short: a title of one sentence, 3 to 5 bullets, speaker notes for the rest. Give each slide a short readable id ("intro", "budget"): edits and comments point at it.
To change a deck, call read_deck first (it also returns the comments people left, slide by slide), then edit_deck with only the edits needed. Each edit adds a new version and keeps the same link.`;

const text = (d: string) => z.string().describe(d);

const slideSchema = z
  .object({
    id: z.string().optional().describe("Short stable id, like \"intro\". Generated when missing."),
    layout: z.enum(LAYOUTS).describe("How the slide is laid out."),
    kicker: text("Small label above the title.").optional(),
    title: text("The slide's title. Supports **bold**, *italic*, `code`, [link](https://...).").optional(),
    subtitle: text("A line under the title (title, section, image, stat).").optional(),
    body: text("Paragraphs (columns body, image_text). A blank line starts a new paragraph.").optional(),
    bullets: z.array(z.string()).optional().describe("For bullets: 3 to 5 short points."),
    columns: z
      .array(z.object({ heading: z.string().optional(), body: z.string() }))
      .max(4)
      .optional()
      .describe("For columns: 2 to 4 columns."),
    quote: text("For quote: the quotation.").optional(),
    author: text("For quote: who said it.").optional(),
    value: text("For stat: the big number or word, like \"72%\".").optional(),
    label: text("For stat: what the number means.").optional(),
    image: text("For image and image_text: an https:// or data:image/ URL.").optional(),
    image_alt: text("Describes the image for people who cannot see it.").optional(),
    caption: text("A short credit or caption under the image.").optional(),
    image_side: z.enum(["left", "right"]).optional().describe("For image_text: where the image goes."),
    html: text("For html: free HTML for the whole slide. Inline styles only, sizes in cqw.").optional(),
    notes: text("Speaker notes. Shown to the presenter and reviewers, never on the slide.").optional(),
  })
  .describe("One slide.");

const deckSchema = z.object({
  title: z.string().min(1).max(200).describe("The deck's name."),
  theme: z
    .string()
    .optional()
    .describe(
      "Omit it: the project's theme, else the team's, applies (list_themes). Built-in: clair (white, calm), dada (warm paper, vermilion, bold), nuit (dark, acid green), papier (white, serif titles). Or a team theme's id or name.",
    ),
  lang: z.enum(LANGS).optional().describe("Language of the page's buttons: the deck's language. Default en."),
  author: z.string().optional().describe("Shown on the title slide."),
  slides: z.array(slideSchema).min(1).max(80),
});

const editSchema = z.discriminatedUnion("op", [
  z.object({
    op: z.literal("update_slide"),
    id: z.string(),
    fields: slideSchema.partial().describe("Only the fields to change. An empty string removes a field."),
  }),
  z.object({
    op: z.literal("insert_slide"),
    after: z.string().nullable().optional().describe("Insert after this slide id. null: at the start. Omitted: at the end."),
    slide: slideSchema,
  }),
  z.object({ op: z.literal("delete_slide"), id: z.string() }),
  z.object({
    op: z.literal("move_slide"),
    id: z.string(),
    after: z.string().nullable().optional().describe("Move after this slide id. null: to the start. Omitted: to the end."),
  }),
  z.object({
    op: z.literal("set_deck"),
    title: z.string().optional(),
    theme: z.string().optional().describe("A built-in theme or a team theme's id or name (list_themes). Moves the deck to that theme's latest version."),
    lang: z.enum(LANGS).optional(),
    author: z.string().optional(),
  }),
]);

const publishedSchema = z.object({
  page_id: z.string(),
  deck_id: z.string(),
  version_id: z.string(),
  version_number: z.number(),
  name: z.string(),
  access: z.string(),
  review_link: z.string(),
  stable_link: z.string(),
  slide_count: z.number(),
  outline: z.string(),
  edit_link: z.string().optional(),
});

export interface DeckToolOptions {
  library?: LibraryClient;
  /** Team themes (core). Without it, only the built-in themes. */
  themes?: ThemeClient;
  /** Where people open a deck to change its text themselves, e.g. https://pages.example.com/id/deck/ (the deck id is appended). */
  editorBase?: string;
}

export function registerDeckTools(server: McpServer, client: ArtifactServerClient, options: DeckToolOptions = {}): void {
  const { library, editorBase, themes } = options;
  /** Puts the theme that applies in the deck: asked for, else the folder's, else the team's. Frozen at its current version. */
  const withTheme = async <T extends { theme?: string }>(input: T, folder?: string | null): Promise<T> => {
    if (!themes) {
      if (input.theme && !(THEMES as readonly string[]).includes(input.theme)) throw new Error(`Unknown theme "${input.theme}". Use one of: ${THEMES.join(", ")}.`);
      return input;
    }
    if (input.theme && (THEMES as readonly string[]).includes(input.theme)) return { ...input, theme_data: undefined };
    return { ...input, ...deckThemeFrom(await themes.resolve({ theme: input.theme, folder })) };
  };
  server.registerTool(
    "create_deck",
    {
      title: "Create a slide deck",
      description:
        "Create a slide deck from structured slides and publish it with a link to share. People can read it, present it full screen and comment on each slide.",
      inputSchema: z.object({
        deck: deckSchema,
        share_by_link: z.boolean().optional().describe("true: anyone with the link can open it. Default: signed-in members only."),
        folder: folderField,
        task_id: z.string().optional().describe("The task this work is for (see list_tasks)."),
        new_page: newPageField,
        checks: checksField,
        question_id: questionField,
      }),
      outputSchema: publishedSchema,
    },
    async ({ deck, share_by_link, folder, task_id, new_page, checks, question_id }): Promise<CallToolResult> =>
      guard(async () => {
        // A deck with this name already here: change it instead of making a second one.
        const twin = new_page ? null : await findTwin({ title: (deck as DeckInput).title ?? "", folder, kind: "deck" }, library, client);
        if (twin) return { content: [{ type: "text", text: twinMessage(twin, "deck") }], isError: true };
        const ruleNote = await checkRules(library, { moment: "publish", title: (deck as DeckInput).title ?? "Deck", folder, task_id, checks, question_id });
        const blocked = await whyCannotAdd(library, folder);
        if (blocked) return { content: [{ type: "text", text: blocked }], isError: true };
        const normalized = normalizeDeck(await withTheme(deck as DeckInput, folder));
        const r = await client.publishHtml({ title: normalized.title, html: renderDeck(normalized, { assets: await deckAssets(normalized) }), shareByLink: share_by_link });
        await tagAsDeck(client, r.pageId);
        return withNote(withFiling(published(r, normalized, "Created", editorBase), await fileAfterPublish(library, { kind: "deck", ref: r.pageId, title: r.name, url: r.links.review, folder, content: JSON.stringify(normalized, null, 2), task_id })), ruleNote);
      }),
  );

  server.registerTool(
    "read_deck",
    {
      title: "Read a slide deck",
      description:
        "Read a deck's slides (with their ids) and the open comments people left, grouped by slide. Call it before edit_deck.",
      inputSchema: z.object({ deck_id: z.string().describe("The deck's id (its page_id).") }),
    },
    async ({ deck_id }): Promise<CallToolResult> =>
      guard(async () => {
        workingOn(library, deck_id, "reading");
        const { deck, versionId } = await loadDeck(client, deck_id);
        const comments = await client.listComments(deck_id, "open");
        const bySlide = groupComments(deck, comments);
        const lines = [outline(deck)];
        if (comments.length) {
          lines.push("", "Open comments:");
          for (const [slide, list] of Object.entries(bySlide)) {
            for (const c of list) {
              lines.push(`- ${slide === "_deck" ? "whole deck" : `slide [${slide}]`}: ${c.author}: ${c.body}${c.quoted ? ` (on "${c.quoted.slice(0, 80)}")` : ""}`);
            }
          }
        } else {
          lines.push("", "No open comments.");
        }
        return {
          content: [{ type: "text", text: lines.join("\n") }],
          structuredContent: { deck_id, version_id: versionId, deck, comments_by_slide: bySlide },
        };
      }),
  );

  server.registerTool(
    "edit_deck",
    {
      title: "Edit a slide deck",
      description:
        "Change an existing deck with a list of edits (update, insert, delete, move slides, or change the theme), or replace it whole with `deck`. With Dada Page projects on, this sends a draft people see live on the deck; when a person keeps it, it is published by itself; otherwise it publishes a new version behind the same link.",
      inputSchema: z.object({
        deck_id: z.string().describe("The deck's id (its page_id)."),
        edits: z.array(editSchema).optional().describe("Edits applied in order. Prefer this to resending the whole deck."),
        deck: deckSchema.optional().describe("A whole new deck, to replace every slide at once."),
        share_by_link: z.boolean().optional(),
        task_id: z.string().optional().describe("The task this work is for (see list_tasks)."),
        summary: z.string().max(500).optional().describe("One plain sentence on what changes for people, without technical words. Shown to the person who confirms."),
        asked_for: askedForField,
        checks: checksField,
        question_id: questionField,
      }),
      outputSchema: publishedSchema.partial().extend({ proposal_id: z.string().optional(), status: z.string().optional(), summary: z.string().optional(), kind: z.string().optional(), review_link: z.string().optional(), page_id: z.string().optional(), name: z.string().optional() }),
    },
    async ({ deck_id, edits, deck, share_by_link, task_id, summary, asked_for, checks, question_id }): Promise<CallToolResult> =>
      guard(async () => {
        if (!edits?.length && !deck) throw new Error("Send edits or a whole deck.");
        workingOn(library, deck_id, "writing");
        let next: Deck;
        // Your draft that waits for a yes, if there is one: new edits add to it. Otherwise the deck people see.
        const from = library ? await startingPoint(library, client, deck_id, "deck") : null;
        const startDeck = async () => (from ? (JSON.parse(from.content) as Deck) : (await loadDeck(client, deck_id)).deck);
        const ops = await Promise.all(((edits ?? []) as DeckOp[]).map((e) => (e.op === "set_deck" && e.theme ? withTheme(e) : e)));
        if (deck) {
          let input = deck as DeckInput;
          if (input.theme) input = await withTheme(input);
          else {
            // A whole new deck keeps the theme it had.
            const current = await startDeck();
            input = { ...input, theme: current.theme, theme_data: current.theme_data };
          }
          next = normalizeDeck(input);
          if (ops.length) next = applyOps(next, ops);
        } else {
          next = applyOps(await startDeck(), ops);
        }
        const ruleNote = await checkRules(library, { moment: "publish", title: next.title, ref: deck_id, task_id, checks, question_id });
        if (library) {
          // The rendered page goes along, so people see the draft live and keeping it publishes it at once.
          const render = await deckPageHtml(deck_id, next, editorBase).catch(() => undefined);
          // The deck opens on the first slide this change touches.
          const focus = firstSlideTouched(ops, next);
          return withNote(await proposeChange(library, { kind: "deck", ref: deck_id, title: next.title, content: JSON.stringify(next, null, 2), summary, task_id, render, ...(focus ? { focus } : {}) }, asked_for && from ? { asked_for, live: from.live, client, editorBase } : undefined), ruleNote);
        }
        const r = await publishDeck(client, deck_id, next, editorBase, share_by_link);
        return withFiling(published(r, next, "Updated", editorBase), await fileAfterPublish(library, { kind: "deck", ref: r.pageId, title: r.name, url: r.links.review, content: JSON.stringify(next, null, 2) }));
      }),
  );
}

function withFiling(result: CallToolResult, note: string): CallToolResult {
  if (!note) return result;
  const [first, ...rest] = result.content ?? [];
  if (first?.type === "text") return { ...result, content: [{ ...first, text: first.text + note }, ...rest] };
  return result;
}

export async function loadDeck(
  client: ArtifactServerClient,
  deckId: string,
): Promise<{ deck: Deck; versionId: string; name: string; reviewLink?: string; current: boolean }> {
  const page = await client.readPage(deckId);
  const deck = extractDeck(page.text);
  if (!deck) throw new Error(`"${page.name}" is a page, not a Dada Deck. Use publish_page to change it.`);
  // Made by this version of the renderer (it writes its name in <meta name="generator">)?
  const current = page.text.includes(`<meta name="generator" content="${GENERATOR}">`);
  return { deck, versionId: page.versionId, name: page.name, reviewLink: page.reviewLink, current };
}

/** The id of the first slide an edit changes, adds or moves (null for a deck-wide change). */
export function firstSlideTouched(ops: readonly DeckOp[], next: Deck): string | null {
  for (const op of ops) {
    if (op.op === "update_slide" || op.op === "move_slide") return op.id;
    if (op.op === "insert_slide") {
      const id = (op.slide as { id?: string }).id;
      if (id) return id;
      const at = op.after ? next.slides.findIndex((s) => s.id === op.after) + 1 : 0;
      return next.slides[at]?.id ?? null;
    }
    if (op.op === "delete_slide") continue;
  }
  return null;
}

/** The deck as the page people open (the same HTML publishDeck sends). */
export async function deckPageHtml(deckId: string, deck: Deck, editorBase?: string): Promise<string> {
  return renderDeck(deck, { assets: await deckAssets(deck), links: { edit: editorBase ? editorBase + encodeURIComponent(deckId) : undefined } });
}

/** Publishes a new version of an existing deck. The page links to its editor, since its id is known. */
export async function publishDeck(
  client: ArtifactServerClient,
  deckId: string,
  deck: Deck,
  editorBase?: string,
  shareByLink?: boolean,
  onVersion?: string,
): Promise<PublishResult> {
  const r = await client.publishHtml({
    title: deck.title,
    html: await deckPageHtml(deckId, deck, editorBase),
    pageId: deckId,
    shareByLink,
    onVersion,
  });
  await tagAsDeck(client, deckId);
  return r;
}

/** The "deck" tag tells the library and the page view that this page is a deck (they show "Modifier"). */
export async function tagAsDeck(client: ArtifactServerClient, deckId: string): Promise<void> {
  try {
    await client.addTag(deckId, "deck");
  } catch (error) {
    console.warn(`Could not tag ${deckId} as a deck: ${error instanceof Error ? error.message : error}`);
  }
}

/** Finds which slide a comment is pinned to, from the element it was left on. */
export function slideOfComment(deck: Deck, c: CommentSummary): string {
  const m = c.selector?.match(/#slide-([a-z0-9_-]+)/i);
  if (m && deck.slides.some((s) => s.id === m[1])) return m[1];
  return "_deck";
}

function groupComments(deck: Deck, comments: CommentSummary[]): Record<string, CommentSummary[]> {
  const out: Record<string, CommentSummary[]> = {};
  for (const c of comments) (out[slideOfComment(deck, c)] ??= []).push(c);
  return out;
}

function published(r: PublishResult, deck: Deck, verb: string, editorBase?: string): CallToolResult {
  const editLink = editorBase ? editorBase + encodeURIComponent(r.pageId) : undefined;
  const structured = {
    ...(editLink ? { edit_link: editLink } : {}),
    page_id: r.pageId,
    deck_id: r.pageId,
    version_id: r.versionId,
    version_number: r.versionNumber,
    name: r.name,
    access: r.access,
    review_link: r.links.review,
    stable_link: r.links.artifact,
    slide_count: deck.slides.length,
    outline: outline(deck),
  };
  return {
    content: [
      {
        type: "text",
        text:
          `${verb} deck "${r.name}" (${deck.slides.length} slides, version ${r.versionNumber}, deck_id ${r.pageId}). ` +
          `Share this link: ${r.links.review}` +
          (r.access === "public_link" ? " (anyone with the link)" : " (signed-in members only)") +
          (editLink ? `. People can change the text themselves at ${editLink}` : "") +
          `\n${structured.outline}`,
      },
    ],
    structuredContent: structured,
  };
}

async function guard(fn: () => Promise<CallToolResult>): Promise<CallToolResult> {
  try {
    return await fn();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { isError: true, content: [{ type: "text", text: `Dada Deck could not do this: ${message}` }] };
  }
}
