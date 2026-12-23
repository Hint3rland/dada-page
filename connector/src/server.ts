import { fillGalleries, GALLERY_INSTRUCTIONS, heavyFilms, keepHeavyField, registerGalleryTools } from "./gallery.js";
import { meterTools, type UsageMeter } from "./usage.js";
import { registerAppResource, registerAppTool, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { McpServer, type CallToolResult } from "@modelcontextprotocol/server";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { findTwin, newPageField, twinMessage } from "./duplicates.js";
import { streamDraft, workingOn } from "./presence.js";
import { ArtifactServerClient } from "./artifact-server.js";
import { BugSink, registerBugTool, type ReportContext } from "./bug-reports.js";
import { DECK_INSTRUCTIONS, registerDeckTools } from "./deck-tools.js";
import { mentionsIn, registerInboxTools } from "./inbox.js";
import { guidesInstructions, registerGuides, type Guides } from "./skills.js";
import type { WriteBridge, WriteCaller } from "./write-bridge.js";
import type { LibraryClient } from "./library.js";
import { pageAdvice } from "./page-checks.js";
import { pageTheme, withPageTheme, type ThemeClient } from "./themes.js";
import { registerThemeTools, THEME_INSTRUCTIONS } from "./theme-tools.js";
import { KEEPER_INSTRUCTIONS } from "./reminders.js";
import { fileAfterPublish, folderField, LIBRARY_INSTRUCTIONS, registerLibraryTools, whyCannotAdd } from "./library-tools.js";
import { proposeChange, registerWorkTools, WORK_INSTRUCTIONS } from "./work-tools.js";
import { askInChat, registerChatConfirm } from "./chat-confirm.js";
import { LIVE_INSTRUCTIONS, registerLiveTools } from "./live-tools.js";
import { registerSkillTools, SKILL_INSTRUCTIONS } from "./skill-tools.js";
import { checkRules, checksField, questionField, RULE_INSTRUCTIONS, withNote } from "./rule-checks.js";
import { registerRoleTools, ROLE_INSTRUCTIONS } from "./role-tools.js";
import { CANVAS_INSTRUCTIONS, registerCanvasTools } from "./canvas-tools.js";
import { registerSheetTools, SHEET_INSTRUCTIONS } from "./sheet-tools.js";
import { MEDIATHEQUE_INSTRUCTIONS, registerMediathequeTools } from "./mediatheque-tools.js";
import { MEDIA_INSTRUCTIONS, registerMediaTools, type MediaClient } from "./media-tools.js";
import { registerSetupTools, SETUP_INSTRUCTIONS, type SetupClient } from "./setup-tools.js";
import { DADALAND_INSTRUCTIONS, registerDadalandTools, type DadalandClient } from "./dadaland-tools.js";
import { registerSourceTools, SOURCE_INSTRUCTIONS, type SourceClient } from "./source-tools.js";
import { withToolHints } from "./tool-hints.js";
import { icons, withToolIcons } from "./icons.js";
import { withOutputSchemas } from "./output-schemas.js";
import { withWorkCards, WORK_CARD_URI } from "./cards.js";
import { EXPORT_INSTRUCTIONS, registerExportTools } from "./export-tools.js";
import { tasksExtension } from "./long-work.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const UI_FILE = path.join(HERE, "..", "dist", "ui", "page-card.html");
const WORK_UI_FILE = path.join(HERE, "..", "dist", "ui", "work-card.html");
export const PAGE_CARD_URI = "ui://open-base/page-card.html";

export interface ConnectorOptions {
  client: ArtifactServerClient;
  /** Where people edit a deck's text themselves, e.g. https://pages.example.com/id/deck/ */
  deckEditorBase?: string;
  /** Origins the page card may frame or link to, e.g. the artifact-server app origin. */
  frameDomains?: string[];
  /** The skills from the repository's skills/ folder. */
  guides?: Guides;
  /** Where report_bug sends reports. */
  bugs?: BugSink;
  /** Dada Write's tools, forwarded to the Write server. */
  write?: { bridge: WriteBridge; tools: Awaited<ReturnType<WriteBridge["tools"]>> };
  /** Projects and folders (core's library). Off when not configured. */
  library?: LibraryClient;
  /** Team themes (core). Off when not configured. */
  themes?: ThemeClient;
  /** Images, videos and sounds for pages (core). Off when not configured. */
  media?: MediaClient;
  /** Projects' setup: AIs, places, machines, what is blocked (core). */
  setup?: SetupClient;
  /** Dadaland on the team's credits, through core (Réglages > Outils reliés). */
  dadaland?: DadalandClient;
  /** The person's linked Drive files and Obsidian notes (core, Réglages > Outils reliés). */
  sources?: SourceClient;
  /** Who is calling: the assistant and, when sign-in is on, the person. */
  caller?: WriteCaller & ReportContext;
  /** Counts tool calls (no content) for the team's "Utilisation" page. */
  usage?: { meter: UsageMeter; client?: string };
  /** Hosted offer: the organisation this connector belongs to. Each organisation has its own connector. */
  organisation?: { name: string; url?: string };
  /** This connector's public address (without /mcp): icons are served under it. */
  publicBase?: string;
  /** The website shown next to the connector in the agent's list. */
  websiteUrl?: string;
}

/** Tells the agent which organisation it is in, and how to choose when the person has several. */
export function organisationInstructions(org: { name: string; url?: string }): string {
  return `This connector is the Dada Page organisation "${org.name}"${org.url ? ` (${org.url})` : ""}. Everything you publish here goes to "${org.name}" only.
A person can belong to several organisations: each one has its own Dada Page connector, named after it. Before publishing, check you are in the organisation that holds the project the person means (list_folders). If the project is not here, use the connector of the right organisation. If the same project name exists in more than one, ask which organisation. When you give a link, say which organisation it is in.`;
}

const INSTRUCTIONS = `Dada Page keeps what you make with people: pages (Web), slide decks (Deck) and documents (Doc). People open them by link, comment, and you publish new versions behind the same link.
Use publish_page to publish a finished HTML page. Send one self-contained HTML document: inline all CSS and JavaScript, use data: URLs or https images. Scripts and stylesheets from other websites (CDNs) are blocked on the published page, so do not rely on them.
To change a page that exists, call publish_page again with its page_id: this adds a new version and keeps the same stable link. Never publish a new page to change an old one; find its page_id with list_pages (query) or search_library. A second page with the same name in the same folder is refused unless the person asked for a copy (new_page: true).
Use read_comments to see what people asked for on a page, then publish a new version that addresses it.
People ask you things in comments by writing @Claude, @ChatGPT, @Agent or @IA. When the person mentions comments or asks what is waiting, call check_inbox (comments, tasks given to you, proposals decided), do each request, then answer_comment on its thread. inbox_history shows what you were asked before.`;

export function createServer(options: ConnectorOptions): McpServer {
  const { client } = options;
  const tasks = tasksExtension(() => options.caller?.user);
  const server = new McpServer(
    {
      name: options.organisation ? `Dada Page · ${options.organisation.name}` : "Dada Page",
      title: options.organisation ? `Dada Page · ${options.organisation.name}` : "Dada Page",
      version: "0.0.2",
      description: "Pages, decks, documents, sheets and canvases made with people, in your team's own space.",
      icons: icons("logo", options.publicBase),
      websiteUrl: options.websiteUrl ?? options.organisation?.url ?? "https://dadapage.com",
    },
    {
      instructions: [
        options.organisation ? organisationInstructions(options.organisation) : "",
        guidesInstructions(options.guides ?? emptyGuides),
        INSTRUCTIONS,
        DECK_INSTRUCTIONS,
        options.library ? LIBRARY_INSTRUCTIONS : "",
        options.library ? KEEPER_INSTRUCTIONS : "",
        options.library ? WORK_INSTRUCTIONS : "",
        options.library ? SKILL_INSTRUCTIONS : "",
        options.library ? RULE_INSTRUCTIONS : "",
        options.library ? ROLE_INSTRUCTIONS : "",
        options.themes ? THEME_INSTRUCTIONS : "",
        options.media ? MEDIA_INSTRUCTIONS : "",
        options.setup ? SETUP_INSTRUCTIONS : "",
        options.dadaland ? DADALAND_INSTRUCTIONS : "",
        options.sources ? SOURCE_INSTRUCTIONS : "",
        options.library ? LIVE_INSTRUCTIONS : "",
        options.library ? CANVAS_INSTRUCTIONS : "",
        options.library ? SHEET_INSTRUCTIONS : "",
        options.library ? MEDIATHEQUE_INSTRUCTIONS : "",
        options.library ? GALLERY_INSTRUCTIONS : "",
        options.library ? EXPORT_INSTRUCTIONS : "",
        options.write?.tools.length ? WRITE_INSTRUCTIONS : "",
        options.bugs ? BUG_INSTRUCTIONS : "",
      ]
        .filter(Boolean)
        .join("\n\n"),
      // Long work (exports) can run as a task the app follows (MCP tasks extension).
      // Each task belongs to the person who started it.
      extensions: [tasks],
    },
  );
  if (options.usage) meterTools(server, options.usage.meter, options.usage.client);
  // Every tool gets its title and the read-only / destructive / open-world hints.
  withToolHints(server);
  // Every tool shows the icon of its format (Web, Deck, Doc, Sheet, Canvas) in the agent's list.
  withToolIcons(server, options.publicBase);
  // Every tool says what it answers as data (output schema), and answers it.
  withOutputSchemas(server);
  // Sheets, canvases, documents and tasks show a card in the chat, like pages and decks.
  withWorkCards(server);

  registerAppTool(
    server,
    "publish_page",
    {
      title: "Publish a page",
      description:
        "Publish a self-contained HTML page to Dada Page (Web) and get a link to share. With page_id (a page already published), this sends a draft people see live on the page; when a person keeps it, it becomes the new version behind the same link.",
      inputSchema: z.object({
        title: z.string().min(1).max(200).describe("The page's name, as people will see it."),
        html: z.string().min(1).describe('One complete, self-contained HTML document (inline CSS and JS). For images and films of the media library, write <dada-gallery folder="Project/Folder"></dada-gallery> or <dada-gallery media="mit_a, mit_b"></dada-gallery>: it is filled when you publish.'),
        page_id: z.string().optional().describe("An existing page's id, to publish a new version of it."),
        share_by_link: z
          .boolean()
          .optional()
          .describe("true: anyone with the link can open it. false or omitted: only signed-in members."),
        folder: folderField,
        task_id: z.string().optional().describe("The task this work is for (see list_tasks)."),
        new_page: newPageField,
        summary: z.string().max(500).optional().describe("With page_id: one sentence on what the change does, shown to the person who confirms."),
        checks: checksField,
        question_id: questionField,
        keep_heavy_films: keepHeavyField,
      }),
      outputSchema: z.object({
        page_id: z.string(),
        version_id: z.string().optional(),
        version_number: z.number().optional(),
        name: z.string(),
        access: z.string().optional(),
        review_link: z.string(),
        stable_link: z.string().optional(),
        version_link: z.string().optional(),
        proposal_id: z.string().optional(),
        status: z.string().optional(),
        summary: z.string().optional(),
        kind: z.string().optional(),
      }),
      _meta: { ui: { resourceUri: PAGE_CARD_URI } },
    },
    async ({ title, html: sent, page_id, share_by_link, folder, task_id, new_page, summary, checks, question_id, keep_heavy_films }, ctx): Promise<CallToolResult> => {
      try {
        // A page with this name already here: change it instead of making a second one.
        const twin = page_id || new_page ? null : await findTwin({ title, folder, kind: "page" }, options.library, client);
        if (twin) return { content: [{ type: "text", text: twinMessage(twin, "page") }], isError: true };
        workingOn(options.library, page_id, "writing");
        // <dada-gallery> tags are filled from the media library.
        const gallery = await fillGalleries(sent, options.library);
        // Original films in a grid: told once, before anything is published. The agent decides.
        const heavy = keep_heavy_films ? null : await heavyFilms(gallery.html, options.library);
        if (heavy) return { content: [{ type: "text", text: heavy }], isError: true };
        // The team's and the project's rules for publishing: every line answered, or a person decides.
        const ruleNote = await checkRules(options.library, { moment: "publish", title, ref: page_id, folder, task_id, checks, question_id });
        // A menu of tabs coded in the page, or a look outside the theme: advice for the agent, never a stop.
        const notes = gallery.note + ruleNote + pageAdvice(sent);
        // The team's theme goes into the page as --theme-* variables (kept as is if the page already has one).
        const html = options.themes && !pageTheme(gallery.html) ? await withPageTheme(gallery.html, await options.themes.css({ folder })) : gallery.html;
        // A page already published changes only through a proposal a person confirms.
        if (page_id && options.library) {
          const proposed = withNote(await proposeChange(options.library, { kind: "page", ref: page_id, title, content: html, summary, task_id }), notes);
          // Apps without a card but able to ask: the person can publish it right here.
          return (await askInChat(ctx, options.library, client, options.deckEditorBase, proposed)) ?? proposed;
        }
        const blocked = await whyCannotAdd(options.library, folder);
        if (blocked) return { content: [{ type: "text", text: blocked }], isError: true };
        const r = await client.publishHtml({ title, html, pageId: page_id, shareByLink: share_by_link });
        const structured = {
          page_id: r.pageId,
          version_id: r.versionId,
          version_number: r.versionNumber,
          name: r.name,
          access: r.access,
          review_link: r.links.review,
          stable_link: r.links.artifact,
        };
        return {
          content: [
            {
              type: "text",
              text:
                `Published "${r.name}" (version ${r.versionNumber}, page_id ${r.pageId}). ` +
                `Share this link: ${r.links.review}` +
                (r.access === "public_link" ? " (anyone with the link)" : " (signed-in members only)") +
                (await fileAfterPublish(options.library, { kind: "page", ref: r.pageId, title: r.name, url: r.links.review, folder, content: html, task_id })) +
                notes,
            },
          ],
          structuredContent: structured,
        };
      } catch (error) {
        return failure(error);
      }
    },
  );

  server.registerTool(
    "list_pages",
    {
      title: "List pages",
      description: "List the most recent pages published to Dada Page, with their page_id. Pass query to find a page by its name before changing it.",
      inputSchema: z.object({
        limit: z.number().int().min(1).max(100).optional(),
        query: z.string().max(200).optional().describe("Words of the page's name (case and accents ignored)."),
      }),
    },
    async ({ limit, query }): Promise<CallToolResult> => {
      try {
        const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
        const words = query ? fold(query).split(/\s+/).filter(Boolean) : [];
        const all = await client.listPages(words.length ? 100 : (limit ?? 20));
        const pages = words.length ? all.filter((p) => words.every((w) => fold(p.name).includes(w))).slice(0, limit ?? 20) : all;
        const text = pages.length
          ? pages.map((p) => `- ${p.name} (page_id ${p.pageId}, ${p.access})`).join("\n")
          : "No pages yet.";
        return { content: [{ type: "text", text }], structuredContent: { pages } };
      } catch (error) {
        return failure(error);
      }
    },
  );

  server.registerTool(
    "read_comments",
    {
      title: "Read comments",
      description: "Read the comments people left on a page, so you can publish a new version that answers them.",
      inputSchema: z.object({
        page_id: z.string(),
        include_resolved: z.boolean().optional(),
      }),
    },
    async ({ page_id, include_resolved }): Promise<CallToolResult> => {
      try {
        workingOn(options.library, page_id, "reading");
        const comments = await client.listComments(page_id, include_resolved ? null : "open");
        const text = comments.length
          ? comments.map((c) => {
                const on = c.quoted ? ` (on "${c.quoted.slice(0, 80)}")` : "";
                const mentioned = mentionsIn(c.body);
                return `- ${c.author}${on}: ${c.body} [${c.state}, version ${c.versionId}, thread_id ${c.id}${c.replyCount ? `, ${c.replyCount} replies` : ""}${mentioned.length ? `, mentions ${mentioned.join(" ")}` : ""}]`;
              }).join("\n")
          : "No open comments.";
        return { content: [{ type: "text", text }], structuredContent: { comments } };
      } catch (error) {
        return failure(error);
      }
    },
  );

  if (options.library) {
    const library = options.library;
    // Called by the page card only (never shown to the model): it passes on the page as the agent writes it.
    server.registerTool(
      "stream_draft",
      {
        title: "Show the page as it is written",
        description: "Used by the Dada Page card while an agent writes a new version of a page: people who have the page open see it grow. Agents do not call it.",
        inputSchema: z.object({
          page_id: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
          html: z.string().max(4_000_000),
          done: z.boolean().optional(),
        }),
        _meta: { ui: { visibility: ["app"] } },
      },
      async ({ page_id, html, done }): Promise<CallToolResult> => {
        const seq = await streamDraft(library, { page_id, html, done });
        return { content: [{ type: "text", text: seq === null ? "not shown" : "shown" }], structuredContent: { shown: seq !== null } };
      },
    );
  }

  registerDeckTools(server, client, PAGE_CARD_URI, { library: options.library, themes: options.themes, editorBase: options.deckEditorBase });
  registerInboxTools(server, client, options.caller?.agent ?? "Agent", options.library);
  if (options.library) {
    registerWorkTools(server, client, options.library, options.deckEditorBase);
    registerChatConfirm(server, client, options.library, PAGE_CARD_URI, options.deckEditorBase);
  }
  if (options.library) registerSkillTools(server, options.library);
  if (options.library) registerRoleTools(server, options.library);
  if (options.library) {
    registerLibraryTools(server, options.library);
    registerLiveTools(server, options.library);
    registerCanvasTools(server, options.library);
    registerSheetTools(server, options.library);
    registerMediathequeTools(server, options.library);
    registerGalleryTools(server, client, options.library);
    registerExportTools(server, options.library, tasks);
  }
  if (options.themes) registerThemeTools(server, options.themes);
  if (options.media) registerMediaTools(server, options.media);
  if (options.setup) registerSetupTools(server, options.setup);
  if (options.dadaland) registerDadalandTools(server, options.dadaland);
  if (options.sources) registerSourceTools(server, options.sources);
  if (options.write?.tools.length) {
    const { bridge } = options.write;
    const caller = options.caller ?? {};
    const library = options.library;
    const onChange = library
      ? async (documentId: string) => {
          const snap = await bridge.snapshot(documentId, caller);
          if (snap) await library.recordVersion({ kind: "write", ref: documentId, title: snap.title, content: snap.markdown, file: "doc.md" });
        }
      : undefined;
    bridge.register(server, options.write.tools, caller, onChange, options.library);
  }
  if (options.bugs) registerBugTool(server, options.bugs, options.caller ?? {});
  if (options.guides) registerGuides(server, options.guides);

  registerAppResource(
    server,
    "Dada Page page card",
    PAGE_CARD_URI,
    { description: "Shows a published page in the conversation, with its share link." },
    async () => ({
      contents: [
        {
          uri: PAGE_CARD_URI,
          mimeType: RESOURCE_MIME_TYPE,
          text: await fs.readFile(UI_FILE, "utf-8"),
          _meta: {
            ui: {
              csp: { frameDomains: options.frameDomains ?? [] },
              prefersBorder: true,
            },
          },
        },
      ],
    }),
  );

  registerAppResource(
    server,
    "Dada Page work card",
    WORK_CARD_URI,
    { description: "Shows a sheet, a canvas, a document or a project's tasks in the conversation, with a button to open it." },
    async () => ({
      contents: [
        {
          uri: WORK_CARD_URI,
          mimeType: RESOURCE_MIME_TYPE,
          text: await fs.readFile(WORK_UI_FILE, "utf-8"),
          _meta: { ui: { prefersBorder: true } },
        },
      ],
    }),
  );

  return server;
}

const WRITE_INSTRUCTIONS = `Dada Doc is the shared text editor (list_documents, create_document, read_document, add_content, replace_block, delete_blocks, rename_document). Use it for text people will keep editing. Read a document before changing it, and prefer small edits.`;

const BUG_INSTRUCTIONS = `If a tool keeps failing after you fixed what its error says, or does something clearly wrong, call report_bug (describe the problem, never paste the person's content), tell the person in one line, and carry on another way.`;

const emptyGuides = { index: new Map() } as Guides;

function failure(error: unknown): CallToolResult {
  const message = error instanceof Error ? error.message : String(error);
  return { isError: true, content: [{ type: "text", text: `Dada Page could not do this: ${message}` }] };
}
