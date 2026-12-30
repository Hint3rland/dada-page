import type { McpServer } from "@modelcontextprotocol/server";

/**
 * What each tool does to the team's data, in one place.
 * Claude and ChatGPT read these hints: a read-only tool can run without asking,
 * a destructive one always asks the person first. Both app directories
 * require all three hints on every tool.
 *
 * - read: the tool only reads.
 * - destroys: the tool can delete or overwrite something with no proposal to confirm.
 *   (Pages and decks change through proposals that a person confirms: not destructive.)
 * - outside: the tool reaches the public internet (it fetches a public address,
 *   or sends a report to the Dada Page team). Everything else stays in the team's own space.
 */
type Kind = "read" | "write" | "destroys";
interface Hint {
  kind: Kind;
  outside?: boolean;
}

const R: Hint = { kind: "read" };
const W: Hint = { kind: "write" };
const D: Hint = { kind: "destroys" };

export const TOOL_HINTS: Record<string, Hint> = {
  // Pages (Web) and decks
  publish_page: W,
  edit_page: W,
  undo_change: W, // puts the version before back, as a new version
  list_pages: R,
  read_comments: R,
  create_deck: W,
  read_deck: R,
  edit_deck: W,
  // Inbox and comments
  check_inbox: W, // marks what it shows as seen
  mark_comment: W,
  answer_comment: W,
  inbox_history: R,
  mark_inbox_done: W,
  watch_comments: R,
  // Tasks, proposals, skills, roles
  list_tasks: R,
  check_project: R,
  list_openings: R,
  create_task: W,
  take_task: W,
  update_task: W,
  check_proposals: R,
  push_proposal: W,
  answer_proposal: W, // the person's answer; the earlier version stays in the history
  ask_to_publish: W, // asks the person in the chat; what they answer is published or dropped
  ask_to_publish_state: R, // the card only, hidden from the model: where its question stands
  answer_proposal_card: W, // the card's buttons only, hidden from the model
  read_skills: R,
  propose_skill: W,
  // Techniques: recipes used again in any project. Every version is kept.
  list_techniques: R,
  use_technique: W, // counts a use
  save_technique: W,
  rate_technique: W,
  list_roles: R,
  change_roles: D, // a role left out of the list is removed
  set_member_role: D, // can take someone out of a project
  // Projects and folders
  list_folders: R,
  search_library: R,
  create_folder: W,
  move_to_folder: W,
  // Sends the project to another organisation of the same person (it leaves this team's space).
  send_project: { kind: "write", outside: true },
  receive_project: W,
  check_move: R,
  // Only asks: an owner confirms on the page. But what follows leaves this team's space.
  start_move: { kind: "write", outside: true },
  ask_to_delete: W, // asks the person in the chat; nothing goes without their yes
  answer_deletion: D, // the person's yes, in words: to the archives
  ask_to_delete_state: R, // the card only, hidden from the model
  answer_deletion_card: D, // the card's buttons only: to the archives, or out of them for good
  make_set: W,
  add_tab: W,
  remove_tab: W,
  open_tab: W,
  set_cover: W,
  export_file: R, // makes a file from what exists; changes nothing
  // Living pages
  read_page_data: R,
  write_page_data: D, // can delete a value
  check_page_requests: R,
  answer_page_request: W,
  // Canvas
  create_canvas: W,
  read_canvas: R,
  claim_area: W,
  finish_area: W,
  edit_canvas: D, // can delete elements
  place_page: W,
  // Sheet
  create_sheet: W,
  read_sheet: R,
  edit_sheet: D, // can delete rows, columns and views
  list_tags: R,
  save_tag: W,
  // Media library
  list_media: R,
  read_media: R,
  add_media: { kind: "write", outside: true }, // can fetch a public https address
  tag_media: W,
  add_to_gallery: W, // the media stay in the library
  // Themes and files
  list_themes: R,
  read_theme: R,
  save_theme: W,
  add_theme_file: { kind: "write", outside: true },
  add_file: { kind: "write", outside: true },
  file_status: R,
  // Project setup
  read_setup: R,
  report_setup: W,
  // Linked Drive files and Obsidian notes (read from Dada's index)
  search_sources: R,
  read_source: R,
  // Help
  report_bug: { kind: "write", outside: true }, // sends a report to the Dada Page team
  read_guide: R,
  // Documents (Doc), forwarded to the Write server
  list_documents: R,
  create_document: W,
  read_document: R,
  add_content: W,
  replace_block: D, // rewrites a block in place
  delete_blocks: D,
  rename_document: W,
  set_document_font: W,
  add_page: W,
  rename_page: W,
  delete_page: D,
  list_comments: R,
  reply_comment: W,
  list_suggestions: R,
  suggest_edit: W,
  resolve_suggestion: D, // accepting or rejecting changes the text
  accept_suggestion: D,
  reject_suggestion: D,
};

export interface ToolAnnotations {
  title?: string;
  readOnlyHint: boolean;
  destructiveHint: boolean;
  openWorldHint: boolean;
  idempotentHint?: boolean;
  [key: string]: unknown;
}

/** The three hints for a tool. Unknown tools are treated as writes that can destroy: the safe side. */
export function hintsFor(name: string): Pick<ToolAnnotations, "readOnlyHint" | "destructiveHint" | "openWorldHint"> {
  const hint = TOOL_HINTS[name] ?? D;
  return {
    readOnlyHint: hint.kind === "read",
    destructiveHint: hint.kind === "destroys",
    openWorldHint: hint.outside === true,
  };
}

/**
 * Makes every tool registered on this server carry its title and the three hints.
 * Call it right after creating the server, before any tool is registered.
 */
export function withToolHints(server: McpServer): McpServer {
  const register = server.registerTool.bind(server) as (...args: unknown[]) => unknown;
  (server as unknown as { registerTool: (...args: unknown[]) => unknown }).registerTool = (name: unknown, config: unknown, ...rest: unknown[]) => {
    const c = (config ?? {}) as { title?: string; annotations?: Record<string, unknown> };
    const annotations: Record<string, unknown> = { ...c.annotations, ...hintsFor(String(name)) };
    if (c.title && !annotations.title) annotations.title = c.title;
    return register(name, { ...c, annotations }, ...rest);
  };
  return server;
}
