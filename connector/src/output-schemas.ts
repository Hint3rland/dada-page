import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

/**
 * What each tool answers, as data (MCP "structured content" with an output schema).
 * The agent reads fields (an id, a link, a status) instead of guessing them from a sentence,
 * and apps can show the result as a card or a table. The sentence stays for older agents.
 *
 * Schemas are open: they name the fields a tool gives, and a tool may give more.
 * Every field is optional, so a tool that answers less (an empty list, a refusal) still fits.
 */
const str = (d: string) => z.string().nullish().describe(d);
const num = (d: string) => z.number().nullish().describe(d);
const bool = (d: string) => z.boolean().nullish().describe(d);
const list = (d: string, item: z.ZodType = z.unknown()) => z.array(item).nullish().describe(d);
const any = (d: string) => z.unknown().optional().describe(d);
const shape = (fields: Record<string, z.ZodType>) => z.looseObject({ message: str("The answer as one sentence, for tools that only say what they did."), ...fields });

const link = str("Full https link people open.");
const reviewLink = str("Link to share or to open the page.");
const task = z.looseObject({
  task_id: z.string(),
  title: z.string().nullish(),
  status: z.string().nullish().describe('"todo", "doing", "review" or "done".'),
  status_label: z.string().nullish(),
  holder: z.string().nullish().describe("Who holds the task now, if anyone."),
  for: z.string().nullish().describe("Who the task is for, if anyone."),
  for_you: z.boolean().nullish(),
  waits_for: z.array(z.unknown()).nullish(),
  link: z.string().nullish(),
});
const published = {
  page_id: str("The page's id (also the deck's id)."),
  version_id: str("The version just made."),
  version_number: num("The version's number."),
  name: str("The name people see."),
  access: str('"public_link" (anyone with the link) or members only.'),
  review_link: reviewLink,
  stable_link: str("The page's permanent address."),
  proposal_id: str("When the change waits for a person: the proposal's id."),
  status: str('"open" (waiting for a person), "published" or "refused".'),
  summary: str("What the change does."),
  kind: str('"page" or "deck".'),
};

export const OUTPUT_SCHEMAS: Record<string, z.ZodType> = {
  // Pages (Web) and decks
  edit_page: shape(published),
  undo_change: shape(published),
  list_pages: shape({ pages: list("Pages, newest first: page_id, name, access.") }),
  read_comments: shape({ comments: list("Comment threads: id (thread_id), author, body, state, quoted text, version.") }),
  read_deck: shape({ deck_id: str("The deck's id."), version_id: str("The version read."), deck: any("The deck as data: title, theme, slides."), comments_by_slide: any("Open comments, by slide id.") }),
  // Inbox and comments
  check_inbox: shape({ items: list("What waits for you: comments, tasks, decided proposals."), others: list("What waits for others.") }),
  mark_comment: shape({ thread: any("The thread's new state.") }),
  answer_comment: shape({}),
  inbox_history: shape({ items: list("What you were asked before."), counts: any("How many are unread, to do, done this week.") }),
  mark_inbox_done: shape({}),
  watch_comments: shape({ events: list("New events since the cursor."), next: any("The cursor to pass next time.") }),
  // Tasks, proposals, skills, roles
  list_tasks: shape({
    projects: list("Without project: the projects, with project_id, name, open_tasks, open_proposals, link."),
    project: any("With project: the project (project_id, name, link)."),
    tasks: list("With project: its tasks.", task),
  }),
  check_project: shape({ ready: bool("true when someone else can take the project over."), ok: num("Checks passed."), total: num("Checks in all."), checks: list("Each check: id, state, fix_by, things."), link }),
  list_openings: shape({ days: num("How many days back this looks."), counted_since: str("Openings are known from this moment on."), pages: list("Pages with a link or an opening: page_id, name, kind, count, openings (name, email, via, version, at), link.") }),
  create_task: shape({ task: task.nullish(), existed: bool("true when a task with this key was already there."), project: str("The project's name.") }),
  take_task: shape({ task: task.nullish() }),
  update_task: shape({ task: task.nullish() }),
  check_proposals: shape({ proposals: list("Your proposals: proposal_id, kind, ref, title, summary, status, decided_by, link.") }),
  push_proposal: shape(published),
  answer_proposal: shape({ results: list("One line per proposal: proposal_id, status (published, refused or failed), name, version_number, review_link, error.") }),
  ask_to_publish: shape({
    question: str("The question asked."),
    changes: list("The changes in the question: proposal_id, draft, name, summary, review_link."),
    look_at: str("The change drawn with the question."),
    results: list("When the person answered at once: proposal_id, status (published, refused or failed), name, version_number, review_link, error."),
  }),
  ask_to_publish_state: shape({ changes: list("Each change: proposal_id, state (waiting, changed, confirmed, published or refused), ticket, open_link."), preview_html: str("The change to look at, as people will see it.") }),
  answer_proposal_card: shape({ results: list("One line per change: proposal_id, status (published, refused or failed), name, version_number, review_link, error.") }),
  ask_to_delete: shape({
    request_id: str("The question's id, for answer_deletion."),
    kind: str('"delete" (to the archives) or "empty" (out of the archives, for good).'),
    entries: list("What goes: title, kind, path, pages, media (photos and videos in a folder)."),
    pages: num("How many pages go in all."),
    state: str('When the person answered at once: "done" or "refused".'),
    titles: list("When done: what was deleted.", z.string()),
    failed: list("What could not be deleted.", z.string()), kept: list("Folders that stay in the archives with their photos and videos.", z.string()),
  }),
  answer_deletion: shape({ request_id: str("The question's id."), state: str('"done" or "refused".'), titles: list("What was deleted.", z.string()), failed: list("What could not be deleted.", z.string()), kept: list("Folders that stay in the archives with their photos and videos.", z.string()) }),
  ask_to_delete_state: shape({ state: str('"waiting", "done", "refused" or "changed".'), ticket: str("For the card's buttons.") }),
  answer_deletion_card: shape({ request_id: str("The question's id."), state: str('"done" or "refused".'), titles: list("What was deleted.", z.string()), failed: list("What could not be deleted.", z.string()), kept: list("Folders that stay in the archives with their photos and videos.", z.string()) }),
  read_skills: shape({ team: any("The team's instructions."), project: any("The project's instructions."), open_proposals: list("Changes waiting for a lead."), refused: list("Changes refused, with why.") }),
  propose_skill: shape({ proposal_id: str("The proposal."), review_link: str("Where a lead confirms it.") }),
  list_techniques: shape({ techniques: list("Techniques, most used first: id, title, summary, result, uses, rating, link."), technique: any("With technique: the whole recipe."), file: any("With file: its name, its text, its address.") }),
  use_technique: shape({ technique: any("The whole recipe to follow: gives, choices, stack, time, stages (or steps and watch in the first ones), prompt.") }),
  save_technique: shape({ technique_id: str("The technique's id."), version: num("Its version."), link, advice: list("What would make it easier to use again.", z.string()) }),
  rate_technique: shape({ technique_id: str("The technique's id."), rating: any("Average and how many people."), uses: num("How many times it was used."), link }),
  list_roles: shape({ roles: list("The project's roles."), members: list("Who has which role.") }),
  change_roles: shape({ saved: bool("true when the roles changed at once."), proposal_id: str("Otherwise: the proposal a lead confirms."), review_link: str("Where a lead confirms it.") }),
  set_member_role: shape({ person: str("The person's id."), role: str("Their role now, or empty.") }),
  // Projects and folders
  list_folders: shape({ folders: list("The projects and folders, with their ids and paths."), items: list("What they hold: pages, decks, documents, sheets, canvases.") }),
  search_library: shape({ results: list("What matched: id, kind, title, path, link.") }),
  create_folder: shape({ id: str("The folder's id."), title: str("Its name."), path: list("Its path, from the project down.") }),
  move_to_folder: shape({ id: str("What moved."), title: str("Its name."), path: list("Where it is now.") }),
  make_set: shape({ set: any("The set: its folder and its tabs, or null when it is no longer a set.") }),
  add_tab: shape({ set: any("The set with its tabs.") }),
  remove_tab: shape({ set: any("The set with its tabs.") }),
  open_tab: shape({ tab: any("The tab shown."), screens: num("How many screens show it.") }),
  set_cover: shape({ ref: str("What the cover is for.") }),
  export_file: shape({
    title: str("What was exported."),
    kind: str("Its kind: write, sheet, deck, board, canvas or folder."),
    format: str("The file type."),
    file_name: str("The file's name."),
    bytes: num("Its size in bytes."),
    download_link: str("Where the person downloads it (signed in)."),
    print_page: bool("pdf: true, the link opens a page the browser prints as a PDF."),
  }),
  // Living pages
  read_page_data: shape({ items: list("The page's shared data: key, value, scope."), requests: list("Questions the page sent to the agent.") }),
  write_page_data: shape({ item: any("The value saved.") }),
  check_page_requests: shape({ requests: list("Questions waiting for an answer.") }),
  answer_page_request: shape({ request: any("The request, answered.") }),
  // Canvas
  create_canvas: shape({ canvas_id: str("The canvas."), page_id: str("Its first page."), link }),
  read_canvas: shape({ canvas: any("The canvas: id, title, pages."), nodes: list("What is on it: id, type, page, position, size, text."), steps: any("A workflow: each step's signature, and the steps to redo.") }),
  claim_area: shape({ claim_id: str("Pass it to finish_area.") }),
  finish_area: shape({}),
  edit_canvas: shape({ nodes: list("What changed: id, type, deleted.") }),
  place_page: shape({ id: str("The new element."), x: num("Where it is, left."), y: num("Where it is, top.") }),
  // Sheet
  create_sheet: shape({ sheet_id: str("The sheet."), link }),
  read_sheet: shape({ sheet_id: str("The sheet."), link, items: list("The rows.") }),
  edit_sheet: shape({ sheet_id: str("The sheet."), link }),
  list_tags: shape({ lists: list("Lists of tags."), tags: list("The tags.") }),
  save_tag: shape({ tag: any("The tag saved."), list: any("Its list.") }),
  // Media and files
  list_media: shape({ items: list("Photos and videos."), overview: any("How many, by kind.") }),
  read_media: shape({ id: str("The media's id."), url: str("Where to show it.") }),
  add_media: shape({ items: list("Media added."), errors: list("What could not be added, and why.") }),
  tag_media: shape({}),
  add_to_gallery: shape({ gallery: str("The gallery changed."), added: list("Ids of the media added or refreshed."), removed: list("Ids of the media taken out.") }),
  add_file: shape({ id: str("The file's id."), url: str("Its stable address, once complete."), state: str('"uploading" or "complete".'), upload_url: str("Where to send the bytes."), part_bytes: num("The size of each part, in bytes.") }),
  file_status: shape({ id: str("The file's id."), state: str('"uploading" or "complete".'), files: list("Recent files.") }),
  // Themes
  list_themes: shape({ themes: list("The team's themes.") }),
  read_theme: shape({ id: str("The theme's id."), name: str("Its name."), status: str("built-in, draft or approved.") }),
  save_theme: shape({ id: str("The theme's id."), name: str("Its name."), status: str("built-in, draft or approved.") }),
  add_theme_file: shape({ file: any("The file added."), theme: any("The theme now.") }),
  // Project setup
  read_setup: shape({}),
  report_setup: shape({}),
  // Help
  report_bug: shape({ report_id: str("The report."), issue_url: str("The public issue, when there is one."), sent_to_team: bool("true when the team got it.") }),
  read_guide: shape({}),
  // Documents (Doc), forwarded to the Write server
  list_documents: shape({ documents: list("Documents: id, title, updated.") }),
  create_document: shape({ document_id: str("The document."), link, block_ids: list("Ids of the blocks made.") }),
  read_document: shape({ document_id: str("The document."), link, title: str("Its title."), pages: list("Its pages."), page: any("The page shown."), markdown: str("The page as Markdown.") }),
  add_content: shape({ block_ids: list("Ids of the blocks made.") }),
  replace_block: shape({ block_ids: list("Ids of the blocks made.") }),
  delete_blocks: shape({}),
  rename_document: shape({}),
  set_document_font: shape({ titles: str("Font of titles."), body: str("Font of the text.") }),
  add_page: shape({ page_id: str("The new page."), block_ids: list("Ids of its blocks.") }),
  rename_page: shape({}),
  delete_page: shape({}),
  list_comments: shape({ comments: list("Open comment threads.") }),
  reply_comment: shape({}),
  list_suggestions: shape({ suggestions: list("Suggested changes.") }),
  suggest_edit: shape({ suggestion_id: str("The suggestion."), link }),
  resolve_suggestion: shape({}),
  accept_suggestion: shape({}),
  reject_suggestion: shape({}),
};

/** Tools with no schema of their own here get this one: a sentence, and any fields. */
const FALLBACK = shape({});

type Handler = (...args: unknown[]) => Promise<CallToolResult> | CallToolResult;

/** The text of a result, for tools that answer only in words. */
const textOf = (r: CallToolResult) =>
  (r.content ?? [])
    .map((c) => (c.type === "text" ? c.text : ""))
    .filter(Boolean)
    .join("\n");

/**
 * Makes every tool registered on this server declare what it answers, and always answer it as data.
 * A tool that gives no data gets { message }. Data that does not fit the schema is kept under data
 * (and logged), so the agent still gets an answer instead of an error.
 * Call it right after creating the server, before any tool is registered.
 */
export function withOutputSchemas(server: McpServer): McpServer {
  const register = server.registerTool.bind(server) as (...args: unknown[]) => unknown;
  (server as unknown as { registerTool: (...args: unknown[]) => unknown }).registerTool = (name: unknown, config: unknown, handler: unknown) => {
    const c = (config ?? {}) as { outputSchema?: z.ZodType };
    const schema = c.outputSchema ?? OUTPUT_SCHEMAS[String(name)] ?? FALLBACK;
    const wrapped: Handler = async (...args) => {
      const r = await (handler as Handler)(...args);
      // A question to the person (input_required) or a task handle (task) is not the tool's answer yet.
      const kind = (r as { resultType?: string } | undefined)?.resultType;
      if (!r || r.isError || kind === "input_required" || kind === "task") return r;
      if (r.structuredContent === undefined) return { ...r, structuredContent: { message: textOf(r) } };
      if (schema.safeParse(r.structuredContent).success) return r;
      console.warn(`[output] ${String(name)}: data does not fit its schema, sent under "data".`, JSON.stringify(schema.safeParse(r.structuredContent).error?.issues).slice(0, 300));
      return { ...r, structuredContent: { message: textOf(r), data: r.structuredContent } };
    };
    return register(name, { ...c, outputSchema: schema }, wrapped);
  };
  return server;
}
