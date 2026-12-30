import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { treeText, type LibraryClient } from "./library.js";
import { afterWork, NEW_PROJECT_NUDGE } from "./reminders.js";

export const LIBRARY_INSTRUCTIONS = `Work is organised in projects. A project is a folder; folders can hold sub-folders, pages, decks, documents and sheets. Call list_folders to see them. When you publish (publish_page, create_deck), pass folder with the project or folder path, e.g. "Nuit Blanche/Repérages", so people find it there. Use create_folder for a folder that does not exist yet (only when the person asked for it or clearly needs it), and move_to_folder to file something published earlier. Cards show a cover found by itself; set_cover chooses one when the person asks. To link to a project, folder or page in a document, use its link /id/library/go/<id> (search_library finds ids). When several pages of different kinds belong together (a reader, a document, a sheet, a deck…), make their folder a set with make_set: Dada then shows the same floating tab bar on each of them. add_tab and remove_tab change one tab; open_tab shows the person one tab on their screen. Never hand-code a menu of links inside the pages.`;

export const folderField = z
  .string()
  .optional()
  .describe('Where to file it: a project or folder path such as "Nuit Blanche/Repérages", or a folder id. Omit to leave it where it is (new things go "outside any project").');

export function registerLibraryTools(server: McpServer, library: LibraryClient): void {
  server.registerTool(
    "list_folders",
    {
      title: "List projects and folders",
      description: "List the projects and folders in Dada Page, with what each one holds and their ids.",
      inputSchema: z.object({ with_items: z.boolean().optional().describe("false: folders only. Default true.") }),
      annotations: { readOnlyHint: true },
    },
    async ({ with_items }) =>
      guard(async () => {
        const tree = await library.tree();
        return { content: [{ type: "text", text: treeText(tree, with_items !== false) }], structuredContent: tree };
      }),
  );

  server.registerTool(
    "search_library",
    {
      title: "Find a project, folder or page",
      description: "Find projects, folders, pages, decks and documents by name. Returns their ids, paths and links.",
      inputSchema: z.object({ query: z.string().describe("Words from the name.") }),
      annotations: { readOnlyHint: true },
    },
    async ({ query }) =>
      guard(async () => {
        const { results } = await library.search(query);
        const text = results.length
          ? results.map((r) => `- ${r.kind} "${r.title}" in ${r.path.join(" / ") || "(top level)"} [id ${r.id}] link /id/library/go/${r.id}`).join("\n")
          : "Nothing found.";
        return { content: [{ type: "text", text }], structuredContent: { results } };
      }),
  );

  server.registerTool(
    "create_folder",
    {
      title: "Create a project or folder",
      description: 'Create a project, or a folder inside one, by path: "Nuit Blanche" makes a project, "Nuit Blanche/Repérages/Paris 11e" makes the missing folders along the way.',
      inputSchema: z.object({ path: z.string().min(1).describe('Names separated by "/".') }),
    },
    async ({ path }) =>
      guard(async () => {
        const names = path.split("/").map((s) => s.trim()).filter(Boolean);
        // A new project (one name, not there before) gets the set-up reminder.
        const isNew = names.length === 1 && !(await library.tree().catch(() => ({ folders: [] as { title: string; parent_id?: string | null }[] }))).folders.some(
          (x) => !(x.parent_id ?? null) && x.title.toLowerCase() === names[0]!.toLowerCase(),
        );
        const f = await library.createFolder(path);
        const note = isNew && f.kind === "project" ? NEW_PROJECT_NUDGE : "";
        return { content: [{ type: "text", text: `Ready: ${[...f.path, f.title].join(" / ")} [id ${f.id}]${note}` }], structuredContent: { ...f } };
      }),
  );

  server.registerTool(
    "move_to_folder",
    {
      title: "File into a folder",
      description:
        "Move a page, deck or document into a project or folder (or out of every project), or move a folder inside another one. Give item_id from list_folders, or page_id (a page or deck you published), or folder_id to move a folder.",
      inputSchema: z.object({
        item_id: z.string().optional(),
        page_id: z.string().optional().describe("A page or deck's page_id / deck_id."),
        kind: z.enum(["page", "deck"]).optional().describe("With page_id: page (default) or deck."),
        title: z.string().optional().describe("With page_id, if it was never filed: its name."),
        folder_id: z.string().optional().describe("A folder to move (instead of an item)."),
        to: z.string().nullable().describe('Destination path or folder id, e.g. "Nuit Blanche/Écriture". null: outside any project (or, for a folder, make it a project).'),
      }),
    },
    async ({ item_id, page_id, kind, title, folder_id, to }) =>
      guard(async () => {
        if (folder_id) {
          const f = await library.moveFolder(folder_id, to);
          return ok(`Moved folder "${f.title}" to ${f.path.join(" / ") || "the top level (now a project)"}.`, f);
        }
        if (item_id) {
          const i = await library.moveItem(item_id, to);
          return ok(`Moved "${i.title}" to ${i.path.join(" / ") || "outside any project"}.`, i);
        }
        if (page_id) {
          const found = (await library.tree()).items.find((i) => i.ref === page_id);
          const i = found
            ? await library.moveItem(found.id, to)
            : await library.fileItem({ kind: kind ?? "page", ref: page_id, title: title ?? page_id, folder: to });
          return ok(`Moved "${i.title}" to ${i.path.join(" / ") || "outside any project"}.`, i);
        }
        throw new Error("Give item_id, page_id or folder_id.");
      }),
  );

  const findFolder = async (folder: string) => {
    const tree = await library.tree();
    const target = tree.folders.find((f) => f.id === folder) ?? tree.folders.find((f) => [...f.path, f.title].join("/").toLowerCase() === folder.split("/").map((s) => s.trim()).join("/").toLowerCase());
    if (!target) throw new Error(`No folder "${folder}". Use list_folders to find it.`);
    return target;
  };
  const said = (screens: number) =>
    screens > 0 ? ` Shown on ${screens} open screen${screens > 1 ? "s" : ""}.` : " The person has no page of this set open right now: give them the link.";

  server.registerTool(
    "make_set",
    {
      title: "Tie pages together with a tab bar",
      description:
        "Make a folder a set: its pages (any kind: Web page, deck, document, sheet, canvas) share one floating tab bar, drawn by Dada the same way in every brick. A click on a tab opens that page in place, at its newest version. Give the tabs in order, each an item_id from list_folders with a short label (one or two words). The pages must be in the same project; put them in the folder first with move_to_folder. Call it again to reorder or rename the tabs; tabs: [] turns the set off (the pages stay where they are). Use it instead of writing a menu of links inside each page.",
      inputSchema: z.object({
        folder: z.string().min(1).describe('The folder: an id or a path such as "Film Nord/Scènes/Découpage".'),
        tabs: z
          .array(z.object({ item_id: z.string().min(1), label: z.string().max(60).optional().describe("Short tab name. Default: the page's title.") }))
          .max(30)
          .describe("The tabs, in order."),
      }),
    },
    async ({ folder, tabs }) =>
      guard(async () => {
        const target = await findFolder(folder);
        const { set } = await library.saveSet(target.id, tabs);
        if (!set) return ok(`"${target.title}" is no longer a set. Its pages stay where they are.`, { set: null });
        return ok(`"${set.folder.title}" is now a set of ${set.tabs.length} pages: ${set.tabs.map((t) => t.label).join(" · ")}. Each of them shows this tab bar.`, { set });
      }),
  );

  const folderArg = z.string().min(1).describe('The set\'s folder: an id or a path such as "Film Nord/Scènes/Découpage".');
  const tabArg = z.string().min(1).describe("The tab: its item_id, or its label.");
  const findTab = async (folder: string, tab: string) => {
    const target = await findFolder(folder);
    const { set } = await library.getSet(target.id);
    if (!set) throw new Error(`"${target.title}" is not a set. Use make_set or add_tab first.`);
    const l = tab.toLowerCase();
    const found = set.tabs.find((t) => t.item_id === tab) ?? set.tabs.find((t) => t.label.toLowerCase() === l) ?? set.tabs.find((t) => t.label.toLowerCase().includes(l));
    if (!found) throw new Error(`No tab "${tab}" in "${target.title}". Its tabs: ${set.tabs.map((t) => t.label).join(" · ")}.`);
    return { target, set, found };
  };

  server.registerTool(
    "add_tab",
    {
      title: "Add one tab to a set",
      description:
        "Add one page to a set's tab bar, at the end, without touching the other tabs. The page (Web page, deck, document, sheet, canvas) must be in the same project: give its item_id from list_folders. A folder that is not a set yet becomes one. To make a new page as a tab, create it in the folder first (create_document, create_sheet, create_canvas, publish_page), then add it. open: true also shows it to the person now.",
      inputSchema: z.object({
        folder: folderArg,
        item_id: z.string().min(1).describe("The page to add: an item_id from list_folders."),
        open: z.boolean().optional().describe("Also open it on the person's screen. Default false."),
      }),
    },
    async ({ folder, item_id, open }) =>
      guard(async () => {
        const target = await findFolder(folder);
        const { set } = await library.addTab(target.id, item_id);
        if (!set) throw new Error("The tab could not be added.");
        let shown = "";
        if (open) shown = said((await library.openTab(target.id, item_id)).screens);
        return ok(`"${set.folder.title}" now has ${set.tabs.length} tabs: ${set.tabs.map((t) => t.label).join(" · ")}.${shown}`, { set });
      }),
  );

  server.registerTool(
    "remove_tab",
    {
      title: "Detach one tab from a set",
      description: "Take one page out of a set's tab bar. The page stays in its folder; only the tab goes. Ask the person first unless they asked for it.",
      inputSchema: z.object({ folder: folderArg, tab: tabArg }),
    },
    async ({ folder, tab }) =>
      guard(async () => {
        const { target, found } = await findTab(folder, tab);
        const { set } = await library.removeTab(target.id, found.item_id);
        return ok(set ? `"${found.label}" is no longer a tab. Tabs left: ${set.tabs.map((t) => t.label).join(" · ")}.` : `"${found.label}" is no longer a tab, and "${target.title}" is no longer a set.`, { set });
      }),
  );

  server.registerTool(
    "open_tab",
    {
      title: "Show the person one tab of a set",
      description:
        "Open one tab of a set on the screens of the person you work for, where a page of that set is open (also inside a portal that shows Dada pages). Use it to show them what you are talking about, or after you changed a page. It changes only their screens, never other people's. Returns how many open screens got it: 0 means they have no page of this set open; give them the link instead.",
      inputSchema: z.object({ folder: folderArg, tab: tabArg }),
    },
    async ({ folder, tab }) =>
      guard(async () => {
        const { target, found } = await findTab(folder, tab);
        const { screens } = await library.openTab(target.id, found.item_id);
        return ok(`Opening "${found.label}" in "${target.title}".${said(screens)}`, { tab: found, screens });
      }),
  );

  server.registerTool(
    "set_cover",
    {
      title: "Set the cover of a card",
      description:
        "Choose the picture a page, deck, document, sheet, canvas or folder shows on its card in Dada Page. Without one, Dada Page finds a cover by itself (the first big picture, else a small view of the page): set one only when the person asks, or when a better picture is obvious (a key frame, the hero image). Give image as an https address or a data:image/jpeg|png|webp URL (900 KB at most), or reset: true to go back to the automatic cover.",
      inputSchema: z.object({
        page_id: z.string().optional().describe("A page or deck's page_id, or a document, sheet or canvas id."),
        item_id: z.string().optional().describe("An item_id from list_folders."),
        folder_id: z.string().optional().describe("A project or folder id: its card shows this picture."),
        image: z.string().max(1_300_000).optional().describe("https://… or data:image/jpeg;base64,…"),
        reset: z.boolean().optional().describe("true: forget the chosen cover, back to automatic."),
      }),
    },
    async ({ page_id, item_id, folder_id, image, reset }) =>
      guard(async () => {
        let ref = folder_id ?? page_id ?? null;
        if (!ref && item_id) ref = (await library.tree()).items.find((i) => i.id === item_id)?.ref ?? null;
        if (!ref) throw new Error("Give page_id, item_id or folder_id.");
        if (reset) {
          await library.resetCover(ref);
          return ok("Cover reset: Dada Page picks it by itself again.", { ref });
        }
        if (!image) throw new Error("Give image (https or data: URL), or reset: true.");
        const saved = await library.setCover(ref, image.startsWith("data:") ? { image } : { url: image });
        return ok("Cover set. Every card of it shows this picture now.", { ref, ...saved });
      }),
  );

  // ---------- sending a project to another organisation ----------
  server.registerTool(
    "send_project",
    {
      title: "Send a project to another organisation",
      description:
        "Copy or move a project or folder, whole, to another Dada Page organisation of the same person: sub-folders, pages, decks, documents, sheets, canvases, media, the project's instructions, rules, theme and open tasks. Only when the person asked for it. Call it without `to` first: it lists their organisations and says what will travel and what will stay behind (tell the person before sending). mode \"copy\" (default) keeps the original; \"move\" archives the original once the other side has it. This returns a ticket: then call receive_project in the receiving organisation with it (within 15 minutes). A move asked by an agent waits for the person to accept it there.",
      inputSchema: z.object({
        folder: z.string().describe('The project or folder: a path such as "Nuit Blanche" or a folder id.'),
        to: z.string().optional().describe("The receiving organisation: its name, or the id given by a first call without `to`."),
        mode: z.enum(["copy", "move"]).optional().describe('"copy" (default) or "move".'),
      }),
    },
    async ({ folder, to, mode }) =>
      guard(async () => {
        if (!to) {
          const r = await library.core<{ linked: boolean; orgs: { name: string; id: string; host: string }[]; send: boolean }>("GET", "/transfers/orgs");
          if (!r.send) throw new Error("This organisation does not allow sending projects elsewhere (an owner can change it in Envois).");
          const plan = await library.core<{ travels: string[]; stays: string[] }>("GET", `/transfers/plan?folder=${encodeURIComponent(folder)}`).catch(() => null);
          const said = plan ? `\nWhat will travel (say it to the person, in their language):\n${plan.travels.map((l) => `- ${l}`).join("\n")}\nWhat will stay behind:\n${plan.stays.map((l) => `- ${l}`).join("\n")}\n` : "";
          if (!r.linked || !r.orgs.length)
            return ok(
              `No other organisation is reachable from here. The person can download the project as a .dada file (${library.link(`/id/transfer/send/${encodeURIComponent(folder)}`)}) and import it in the other one (Envois > Importer).${said}`,
              { ...r, plan },
            );
          return ok(`Where should "${folder}" go? Ask the person if they did not say:\n${r.orgs.map((o) => `- ${o.name} (${o.host}) id: ${o.id}`).join("\n")}\n${said}Then call send_project again with to.`, { ...r, plan });
        }
        const r = await library.core<{ ticket: string; receive_url: string; to: { name: string }; mode: string; name: string; count: number; skipped: number; left?: string[] }>("POST", "/transfers", { folder, to, mode: mode ?? "copy" });
        const left = r.left?.length ? `\nStays behind (tell the person):\n${r.left.map((l) => `- ${l}`).join("\n")}\n` : "";
        return ok(
          `"${r.name}" (${r.count} pages) is ready to go to ${r.to.name}.${left} Now call receive_project in ${r.to.name} with this ticket, within 15 minutes. Or give the person this link: ${r.receive_url}`,
          { ticket: r.ticket, receive_url: r.receive_url, to: r.to, mode: r.mode, left: r.left ?? [] },
        );
      }),
  );

  server.registerTool(
    "receive_project",
    {
      title: "Receive a project from another organisation",
      description:
        "In the receiving organisation: makes the project sent with send_project here, with new links. Give the ticket send_project returned. Without folder it becomes a new project; with folder it goes inside that folder. A move asked by an agent is not done here: you get a link for the person to accept it.",
      inputSchema: z.object({
        ticket: z.string().describe("The ticket (or the receive link) send_project returned."),
        folder: z.string().optional().describe("Where it goes here: a project or folder path or id. Omit for a new project."),
      }),
    },
    async ({ ticket, folder }) =>
      guard(async () => {
        const r = await library.core<{ status: string; confirm_url?: string; message?: string; name?: string; url?: string; counts?: Record<string, number>; notes?: string[] }>("POST", "/transfers/receive", { ticket, folder });
        if (r.status === "waiting_for_person") return ok(`${r.message} ${r.confirm_url}`, r);
        const notes = r.notes?.length ? `\nTell the person what did not follow, or changed on the way:\n${r.notes.map((n) => `- ${n}`).join("\n")}` : "";
        return ok(`"${r.name}" is here: ${r.url}${notes}`, r);
      }),
  );

  server.registerTool(
    "check_move",
    {
      title: "Check a move of the whole Dada Page",
      description:
        "Moving a WHOLE Dada Page (everyone, every project, page, version, comment and media) between the person's own server and the hosted offer, either way. Says what this one is, how big, what will not follow, and where a move under way is. Read this before start_move, and to follow a move. For one project only, use send_project. Only an owner's agent can use it.",
      inputSchema: z.object({}),
    },
    async () =>
      guard(async () => {
        const r = await library.core<MoveState>("GET", "/move");
        const lines = [
          `${r.name || "This Dada Page"}: ${r.side === "hosted" ? "hosted by Dada Page" : "on the person's own server"}, version ${r.version}. ${r.projects} projects, ${r.pages} pages, ${r.media} media, ${r.people} people, ${Math.max(1, Math.round(r.bytes / 1e6))} MB.`,
          "Tell the person before starting:",
          ...r.stays_behind.map((x) => `- ${x}`),
        ];
        const s = r.sending;
        if (s) {
          lines.push(`Move to ${s.to.org || s.to.domain} (${s.to.domain}): ${s.status}${s.status === "sending" && s.size ? ` ${Math.round(((s.sent ?? 0) / s.size) * 100)} %` : ""}.${s.message ? ` ${s.message}` : ""}`);
          if (s.status === "requested" && !r.script_online) lines.push("Next, on the server, in the install folder: ./move.sh send");
          if (s.status === "done" && !s.redirect) lines.push(`Next: the person checks the new place, then sends the old address there (${r.page}). Then each agent connects again, to https://${s.to.domain}/connect/mcp.`);
        }
        if (r.receiving) lines.push(`Receiving here: ${r.receiving.status}.${r.receiving.message ? ` ${r.receiving.message}` : ""}${r.receiving.code ? ` Code for start_move in the Dada Page that leaves: ${r.receiving.code}` : ""}`);
        if (r.archive) lines.push(`Archive for the person's own server: ${r.archive.status}.${r.archive.message ? ` ${r.archive.message}` : ""}${r.archive.status === "ready" ? ` The command to run on the server is on ${r.page}. It opens the whole content: do not ask for it in the conversation, the person runs it.` : ""}`);
        if (!s && !r.receiving && !r.archive) {
          lines.push(
            r.side === "hosted"
              ? `No move under way. To go to one's own server: start_move with action "export".${r.empty ? ' This one is empty: to bring a self-hosted Dada Page here, start_move with action "receive".' : " It already has content, so it cannot receive a whole Dada Page."}`
              : 'No move under way. To go to the hosted offer: the person creates an organisation there, its agent calls start_move with action "receive" in it, then you call start_move here with action "send" and the code.',
          );
        }
        return ok(lines.join("\n"), r);
      }),
  );

  server.registerTool(
    "start_move",
    {
      title: "Ask to move the whole Dada Page",
      description:
        "Prepares a move of the WHOLE Dada Page; it never starts by itself: you get a link where an owner checks and confirms. Only when the person asked to move everything. Call check_move first and tell them what will not follow. Nothing is deleted in the place it leaves.",
      inputSchema: z.object({
        action: z
          .enum(["send", "receive", "export"])
          .describe('"send": from this self-hosted one to a hosted organisation, with its code. "receive": this hosted, empty organisation gets a code to receive one. "export": this hosted organisation prepares an archive for the person\'s own server.'),
        code: z.string().optional().describe('For "send": the code the receiving organisation gave (check_move shows it there once its owner confirmed).'),
      }),
    },
    async ({ action, code }) =>
      guard(async () => {
        const r = await library.core<{ status: string; confirm_url: string }>("POST", "/move/request", { action, code });
        const next = {
          send: "They check the new address and confirm there. Then follow it with check_move.",
          receive: "Once they pressed “Prepare to receive”, check_move gives you the code.",
          export: "Once they pressed “Prepare the archive”, check_move says when it is ready.",
        }[action];
        return ok(`Nothing has started. Give the person this link: ${r.confirm_url}\n${next}`, r);
      }),
  );
}

interface MoveState {
  side: "hosted" | "selfhost";
  name: string;
  version: string;
  people: number;
  projects: number;
  pages: number;
  media: number;
  bytes: number;
  empty: boolean;
  stays_behind: string[];
  page: string;
  script_online: boolean | null;
  sending: { status: string; to: { org: string; domain: string }; sent?: number; size?: number; message?: string; redirect: string | null } | null;
  receiving: { status: string; code?: string; received: number; size?: number; message?: string } | null;
  archive: { status: string; size?: number; message?: string } | null;
}

function ok(text: string, data: object): CallToolResult {
  return { content: [{ type: "text", text }], structuredContent: { ...data } };
}

async function guard(fn: () => Promise<CallToolResult>): Promise<CallToolResult> {
  try {
    return await fn();
  } catch (error) {
    return { isError: true, content: [{ type: "text", text: `Dada Page could not do this: ${error instanceof Error ? error.message : String(error)}` }] };
  }
}

/**
 * Files what was just published in the library. Never fails the publish: a problem becomes a
 * sentence for the agent. Returns text to append to the tool result ("" when off).
 */
const ROLE_NAMES: Record<string, string> = { lead: "lead", editor: "editor", commenter: "commenter", viewer: "viewer", client: "client" };

/**
 * Checks, before making something new, that the person may add it where it goes. An agent has its person's role
 * in the project, never more. Returns a message to give back, or null to go on. Best effort: an older core says nothing.
 */
export async function whyCannotAdd(library: LibraryClient | undefined, folder?: string | null): Promise<string | null> {
  if (!library) return null;
  try {
    const r = await library.roleAt(folder ?? null);
    if (r.can.edit) return null;
    const where = folder ? `in "${folder}"` : "outside any project";
    return r.role
      ? `Not published: your person is ${ROLE_NAMES[r.role] ?? r.role} ${where}, which lets them read and comment but not add things. Ask a lead of the project for the editor role, or comment instead.`
      : `Not published: your person has no access ${where}. Use list_folders to see the projects they are in.`;
  } catch {
    return null;
  }
}

export async function fileAfterPublish(
  library: LibraryClient | undefined,
  input: { kind: "page" | "deck"; ref: string; title: string; url: string; folder?: string; content?: string; task_id?: string },
): Promise<string> {
  if (!library) return "";
  const { content, task_id, ...item } = input;
  if (content !== undefined) {
    // Versions are best effort: publishing already succeeded.
    await library.recordVersion({ kind: input.kind, ref: input.ref, title: input.title, content }).catch((e) => console.error("version:", e instanceof Error ? e.message : e));
  }
  try {
    const entry = await library.fileItem({ ...item, folder: item.folder || undefined });
    const filed = entry.path.length ? ` Filed in ${entry.path.join(" / ")}.` : "";
    return filed + (await afterWork(library, { kind: input.kind, ref: input.ref, title: input.title, path: entry.path, task_id }));
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    return ` It was published but not filed (${why}) Use list_folders, then move_to_folder.`;
  }
}
