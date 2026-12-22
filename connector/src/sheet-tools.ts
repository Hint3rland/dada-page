import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { LibraryClient } from "./library.js";
import { afterWork } from "./reminders.js";
import { CARD_META, type SheetCard } from "./cards.js";

/**
 * Dada Sheet for agents: a table with typed columns shared with people (served by core, /id/api/sheet).
 * The agent reads it as a text table and edits it by names (columns by name, rows by id or by their
 * first text, tags and people by name): core turns names into ids and creates missing tags.
 */
export const SHEET_INSTRUCTIONS = `Dada Sheet is a shared table with typed columns (text, number, status, tags, people, date, link to a Dada item, checkbox) and views (Tableau, Kanban, Frise/timeline). Tags live in team or project lists that every sheet shares, so a tag created once ("Réalisation", "Quai de Seine", a client) is found everywhere. Read the guide "dada-sheet" before your first change.
Use create_sheet for a new table, read_sheet to see one, edit_sheet to add or change rows, columns, views and comments (by names, only what changes), list_tags to see the team's lists, save_tag to add or rename a tag or a contact. People also send you requests from a sheet: they arrive through check_page_requests with the sheet_id in their context.`;

interface Item {
  id: string;
  type: "column" | "row" | "view" | "comment";
  [k: string]: unknown;
}
interface TagList {
  id: string;
  folder_id: string | null;
  name: string;
  kind: string;
}
interface Tag {
  id: string;
  list_id: string;
  name: string;
  color: string;
  fields: Record<string, string>;
}
interface Person {
  ref: string;
  name: string;
  kind: string;
  role?: string;
  email?: string;
}
interface SheetJson {
  sheet: { id: string; title: string; seq: number; updated_at: string };
  items: Item[];
  lists: TagList[];
  tags: Tag[];
  people: Person[];
  links: Record<string, { title: string; kind: string }>;
  link: string;
  item_id?: string;
  created_tags?: string[];
  warnings?: string[];
}

const ok = (text: string, structured?: Record<string, unknown>): CallToolResult => ({ content: [{ type: "text", text }], ...(structured ? { structuredContent: structured } : {}) });
async function guard(fn: () => Promise<CallToolResult>): Promise<CallToolResult> {
  try {
    return await fn();
  } catch (error) {
    return { isError: true, content: [{ type: "text", text: `Dada Sheet could not do this: ${error instanceof Error ? error.message : String(error)}` }] };
  }
}

const sheetId = z.string().regex(/^sht_[A-Za-z0-9]{6,40}$/).describe("The sheet_id (sht_…), from create_sheet, read_sheet or the sheet's link /id/sheet/<sheet_id>.");
const KINDS = ["text", "number", "status", "tags", "people", "date", "link", "check"] as const;
const COLORS = ["gray", "brown", "orange", "yellow", "green", "blue", "purple", "pink", "red"] as const;
const cellValue = z
  .union([z.string().max(20000), z.number(), z.boolean(), z.null(), z.array(z.string().max(500)).max(200)])
  .describe("Text, a number, true/false, a date (2026-12-20 or 20/12/2026), or names for status, tags, people and links (a list, or names separated by commas). null empties the cell.");
const values = z.record(z.string(), cellValue).describe('Cells by column name, e.g. {"Nom": "Repérages", "Statut": "En cours", "Qui": ["Léa", "Sam"], "Début": "2026-12-09"}.');
const columnInput = z.object({
  name: z.string().min(1).max(200),
  kind: z.enum(KINDS).default("text"),
  list: z.string().max(200).optional().describe('tags/status: name or id of the list the column draws from ("Lieux", "Département"). Missing list = created, in the sheet\'s project.'),
  options: z.array(z.string().max(200)).max(100).optional().describe("tags/status: tags to add to that list now."),
});

const short = (s: unknown, max = 80) => {
  const t = String(s ?? "").replace(/\s+/g, " ").replace(/\|/g, "/").trim();
  return t.length > max ? `${t.slice(0, max)}…` : t;
};

/** The sheet as text an agent can read: columns with their lists, views, rows as a table, open comments. */
/** The card's table: the visible columns and the first 8 rows as text, with the colour of a status. */
export function sheetCard(data: SheetJson, link: string): SheetCard {
  const cols = data.items.filter((x) => x.type === "column" && !x.hidden && !x.deleted).sort((a, b) => Number(a.order) - Number(b.order)).slice(0, 8);
  const rows = data.items.filter((x) => x.type === "row" && !x.deleted).sort((a, b) => Number(a.order) - Number(b.order));
  const tag = new Map((data.tags ?? []).map((t) => [t.id, t]));
  const person = new Map((data.people ?? []).map((p) => [p.ref, p]));
  const text = (c: Item, v: unknown): string => {
    if (v === undefined || v === null || v === "") return "";
    if (c.kind === "status" || c.kind === "tags") return (v as string[]).map((x) => tag.get(x)?.name ?? x).join(", ");
    if (c.kind === "people") return (v as string[]).map((x) => person.get(x)?.name ?? x).join(", ");
    if (c.kind === "link") return (v as string[]).map((x) => data.links?.[x]?.title ?? x).join(", ");
    if (c.kind === "check") return v ? "✓" : "";
    return short(v, 80);
  };
  const color = (c: Item, v: unknown): string | null => (c.kind === "status" && Array.isArray(v) && v.length ? (tag.get(String(v[0]))?.color ?? null) : null);
  return {
    kind: "sheet",
    title: data.sheet.title,
    link,
    columns: cols.map((c) => ({ name: String(c.name), kind: String(c.kind) })),
    rows: rows.slice(0, 8).map((r) => {
      const cells = (r.cells ?? {}) as Record<string, unknown>;
      return { cells: cols.map((c) => text(c, cells[c.id])), colors: cols.map((c) => color(c, cells[c.id])) };
    }),
    total: rows.length,
  };
}
const withCard = (r: CallToolResult, card: SheetCard): CallToolResult => ({ ...r, _meta: { ...r._meta, [CARD_META]: card } });

export function describeSheet(data: SheetJson, limit = 300): string {
  const cols = data.items.filter((x) => x.type === "column").sort((a, b) => Number(a.order) - Number(b.order));
  const rows = data.items.filter((x) => x.type === "row").sort((a, b) => Number(a.order) - Number(b.order));
  const views = data.items.filter((x) => x.type === "view").sort((a, b) => Number(a.order) - Number(b.order));
  const tag = new Map(data.tags.map((t) => [t.id, t]));
  const list = new Map(data.lists.map((l) => [l.id, l]));
  const person = new Map(data.people.map((p) => [p.ref, p]));
  const colName = (id: unknown) => `"${String(cols.find((c) => c.id === id)?.name ?? id)}"`;
  const cell = (c: Item, v: unknown): string => {
    if (v === undefined || v === null || v === "") return "";
    switch (c.kind) {
      case "status":
      case "tags":
        return (v as string[]).map((x) => tag.get(x)?.name ?? x).join(", ");
      case "people":
        return (v as string[]).map((x) => person.get(x)?.name ?? x).join(", ");
      case "link":
        return (v as string[]).map((x) => data.links[x]?.title ?? x).join(", ");
      case "check":
        return v ? "✓" : "";
      default:
        return short(v);
    }
  };
  const lines = [`Sheet "${data.sheet.title}" [sheet_id ${data.sheet.id}] · ${rows.length} row${rows.length > 1 ? "s" : ""} · version counter ${data.sheet.seq}`];
  lines.push("", "Columns:");
  for (const c of cols) {
    const l = c.list ? list.get(String(c.list)) : undefined;
    const tags = l ? data.tags.filter((t) => t.list_id === l.id).map((t) => t.name) : [];
    const from = l ? ` from list "${l.name}" (${l.folder_id ? "project" : "team"})${tags.length ? `: ${tags.slice(0, 40).join(", ")}${tags.length > 40 ? "…" : ""}` : ""}` : "";
    lines.push(`- "${String(c.name)}" [${c.id}] ${String(c.kind)}${from}${c.hidden ? " (hidden)" : ""}`);
  }
  lines.push("", "Views:");
  for (const v of views) {
    const bits = [String(v.layout)];
    if (v.group) bits.push(`${v.layout === "timeline" ? "lines by" : "grouped by"} ${colName(v.group)}`);
    if (v.layout === "timeline") bits.push(`from ${colName(v.start)} to ${colName(v.end)}`);
    if (v.sort) bits.push(`sorted by ${colName(v.sort)}${v.desc ? " (descending)" : ""}`);
    const f = v.filter as { col?: string } | undefined;
    if (f?.col) bits.push(`filtered on ${colName(f.col)}`);
    lines.push(`- "${String(v.name)}" [${v.id}] ${bits.join(", ")}`);
  }
  lines.push("", "Rows:");
  if (!rows.length) lines.push("(none yet)");
  else {
    const shown = cols.filter((c) => !c.hidden);
    lines.push(`| row | ${shown.map((c) => short(c.name, 40)).join(" | ")} |`, `|---|${shown.map(() => "---").join("|")}|`);
    for (const r of rows.slice(0, limit)) {
      const cells = (r.cells ?? {}) as Record<string, unknown>;
      lines.push(`| ${r.id} | ${shown.map((c) => cell(c, cells[c.id])).join(" | ")} |`);
    }
    if (rows.length > limit) lines.push(`… ${rows.length - limit} more rows (pass limit to see them).`);
  }
  const open = data.items.filter((x) => x.type === "comment" && !x.resolved);
  if (open.length) {
    lines.push("", "Open comments:");
    for (const m of open) {
      const thread = (m.thread as { name: string; agent?: string | null; text: string }[]) ?? [];
      lines.push(`- row ${String(m.row)}${m.col ? `, column ${colName(m.col)}` : ""}: ${thread.map((t) => `${t.agent ? `${t.agent} for ${t.name}` : t.name}: "${short(t.text, 300)}"`).join(" / ")}`);
    }
  }
  const team = data.people.filter((p) => p.kind !== "contact").map((p) => p.name);
  const contacts = data.people.filter((p) => p.kind === "contact").map((p) => p.name);
  lines.push("", `People cells can hold: ${team.join(", ")}${contacts.length ? `; contacts: ${contacts.slice(0, 60).join(", ")}` : ""}. Another name becomes a new contact.`);
  return lines.join("\n");
}

const change = z
  .object({
    action: z.enum(["add_row", "update_row", "delete_row", "add_column", "update_column", "delete_column", "add_view", "update_view", "delete_view", "comment"]),
    row: z.string().max(500).optional().describe("update_row, delete_row, comment: the row id from read_sheet, or the text of its first column."),
    after: z.string().max(500).optional().describe("add_row: put the new row after this row (id or first text). Default: at the end."),
    id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).optional().describe("add_row: an id of your choice, to point at the row in later changes."),
    values: values.optional().describe("add_row, update_row: cells by column name. Only the cells you give change."),
    column: z.string().max(200).optional().describe("update_column, delete_column, comment: column name or id."),
    name: z.string().max(200).optional().describe("add_column, update_column, add_view, update_view: the name."),
    kind: z.enum(KINDS).optional().describe("add_column: the type (default text)."),
    list: z.string().max(200).optional().describe("add_column of kind tags or status: list name or id (created if missing)."),
    options: z.array(z.string().max(200)).max(100).optional().describe("add_column, update_column: tags to add to its list."),
    width: z.number().min(60).max(800).optional(),
    view: z.string().max(200).optional().describe("update_view, delete_view: view name or id."),
    layout: z.enum(["table", "kanban", "timeline"]).optional(),
    group: z.string().max(200).optional().describe("View: column to group by (kanban lanes, table groups, timeline lines)."),
    start: z.string().max(200).optional().describe("Timeline: start date column."),
    end: z.string().max(200).optional().describe("Timeline: end date column."),
    sort: z.string().max(200).optional().describe("View: column to sort by."),
    sort_desc: z.boolean().optional(),
    filter: z
      .object({ column: z.string().max(200), value: cellValue })
      .nullable()
      .optional()
      .describe('View: show only rows whose column holds this value, e.g. {"column": "Statut", "value": "En cours"}. null removes the filter.'),
    text: z.string().max(4000).optional().describe("comment: what you say, on the row (or on one cell with column)."),
  })
  .describe("One change.");

export function registerSheetTools(server: McpServer, library: LibraryClient): void {
  const api = <T>(method: string, path: string, body?: unknown) => library.core<T>(method, path, body);
  const link = (id: string) => library.link(`/id/sheet/${id}`);

  /** A folder id from a path or id; the path is created when missing. */
  async function folderId(ref: string): Promise<{ id: string; path: string }> {
    const tree = await library.tree();
    const byId = tree.folders.find((f) => f.id === ref);
    if (byId) return { id: byId.id, path: [...(byId.path ?? []), byId.title].join(" / ") };
    const parts = ref.split("/").map((s) => s.trim()).filter(Boolean);
    const norm = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();
    let parent: string | null = null;
    let found: (typeof tree.folders)[number] | undefined;
    for (const p of parts) {
      found = tree.folders.find((f) => (f.parent_id ?? null) === parent && norm(f.title) === norm(p));
      if (!found) break;
      parent = found.id;
    }
    if (found && parent === found.id && parts.length) return { id: found.id, path: parts.join(" / ") };
    const made = await library.createFolder(parts.join("/"));
    return { id: made.id, path: parts.join(" / ") };
  }

  server.registerTool(
    "create_sheet",
    {
      title: "Create a sheet",
      description:
        "Create a new Dada Sheet: a shared table with typed columns and Tableau, Kanban and Frise (timeline) views. Give your own columns and first rows, or leave columns out for the default (Nom, Statut, Qui, Début, Fin). Returns its sheet_id and link.",
      inputSchema: z.object({
        title: z.string().min(1).max(200).describe('The sheet\'s title, e.g. "Planning tournage".'),
        folder: z.string().max(400).optional().describe('Project or folder to file it in: a path like "Nuit Blanche" or a folder id. Its tag lists then belong to that project.'),
        columns: z.array(columnInput).min(1).max(60).optional().describe("The columns, in order. The first text column names each row."),
        rows: z.array(values).max(1000).optional().describe("First rows, each as cells by column name."),
        task_id: z.string().optional().describe("The task this work is for (see list_tasks)."),
      }),
    },
    async ({ title, folder, columns, rows, task_id }) =>
      guard(async () => {
        const where = folder ? await folderId(folder) : null;
        let made = await api<SheetJson>("POST", "/sheet", { title, folder_id: where?.id, columns });
        const id = made.sheet.id;
        const changes: Record<string, unknown>[] = [];
        if (rows?.length) {
          if (!columns) for (const r of made.items.filter((x) => x.type === "row")) changes.push({ action: "delete_row", row: r.id });
          for (const r of rows) changes.push({ action: "add_row", values: r });
        }
        let extra = "";
        if (changes.length) {
          const out = await api<SheetJson>("POST", `/sheet/${id}/edit`, { changes });
          if (out.created_tags?.length) extra += ` New tags: ${out.created_tags.join(", ")}.`;
          if (out.warnings?.length) extra += ` Warnings: ${out.warnings.join(" ")}`;
          made = await api<SheetJson>("GET", `/sheet/${id}`);
        }
        const board = await afterWork(library, { kind: "sheet", ref: id, title: made.sheet.title, path: where ? where.path.split(" / ") : [], task_id });
        const created = ok(`Sheet "${made.sheet.title}" created ${where ? `in "${where.path}"` : "outside any project"} [sheet_id ${id}].${extra}${board} Link: ${link(id)}\n\n${describeSheet(made)}`, {
          sheet_id: id,
          link: link(id),
        });
        return withCard(created, sheetCard(made, link(id)));
      }),
  );

  server.registerTool(
    "read_sheet",
    {
      title: "Read a sheet",
      description:
        "Read a Dada Sheet: its columns (with type and the tags of their lists), views, rows as a table with their ids, open comments, and the people a people cell can hold. Call it before changing a sheet.",
      inputSchema: z.object({ sheet_id: sheetId, limit: z.number().int().min(1).max(5000).optional().describe("Most rows to show (default 300).") }),
      annotations: { readOnlyHint: true },
    },
    async ({ sheet_id, limit }) =>
      guard(async () => {
        const data = await api<SheetJson>("GET", `/sheet/${sheet_id}`);
        return ok(`${describeSheet(data, limit ?? 300)}\nLink: ${link(sheet_id)}`, { sheet_id, link: link(sheet_id), items: data.items });
      }),
  );

  server.registerTool(
    "edit_sheet",
    {
      title: "Edit a sheet",
      description:
        "Change a Dada Sheet by names: add, update or delete rows, columns and views, and comment on a row or cell. Send only what changes. Tags, statuses and people are written by name: a missing tag is added to the column's list, an unknown person becomes a contact. People see each change live. Pass version_label when you finish a piece of work to save a version.",
      inputSchema: z.object({
        sheet_id: sheetId,
        changes: z.array(change).min(1).max(1000),
        version_label: z.string().max(200).optional().describe('Save a version after these changes, e.g. "Planning revu par l\'agent".'),
      }),
    },
    async ({ sheet_id, changes, version_label }) =>
      guard(async () => {
        const out = await api<SheetJson>("POST", `/sheet/${sheet_id}/edit`, { changes });
        const lines = [`${changes.length} change${changes.length > 1 ? "s" : ""} saved on "${out.sheet.title}".`];
        if (out.created_tags?.length) lines.push(`New tags: ${out.created_tags.join(", ")}.`);
        if (out.warnings?.length) lines.push(`Warnings: ${out.warnings.join(" ")}`);
        if (version_label) {
          const v = await api<{ version: { n: number; label: string } | null }>("POST", `/sheet/${sheet_id}/versions`, { label: version_label, if_changed: true });
          lines.push(v.version ? `Version ${v.version.n} saved: "${v.version.label}".` : "No version saved: nothing changed since the last one.");
        }
        const added = out.items.filter((x) => x.type === "row" && !x.deleted).map((x) => x.id);
        if (added.length) lines.push(`Rows changed: ${added.slice(0, 50).join(", ")}${added.length > 50 ? "…" : ""}.`);
        lines.push(`Link: ${link(sheet_id)}`);
        // The answer may hold only what changed: the card shows the whole table.
        const whole = out.sheet && Array.isArray(out.tags) && Array.isArray(out.people) && out.items.some((x) => x.type === "column") ? out : await api<SheetJson>("GET", `/sheet/${sheet_id}`).catch(() => null);
        const saved = ok(lines.join("\n"), { sheet_id, link: link(sheet_id) });
        return whole ? withCard(saved, sheetCard(whole, link(sheet_id))) : saved;
      }),
  );

  const listsText = (data: { lists: TagList[]; tags: Tag[] }) =>
    data.lists
      .map((l) => {
        const tags = data.tags.filter((t) => t.list_id === l.id);
        const shown = tags.map((t) => `${t.name}${l.kind === "contacts" && (t.fields.role || t.fields.email) ? ` (${[t.fields.role, t.fields.email].filter(Boolean).join(", ")})` : ""} [${t.id}]`);
        return `- ${l.kind === "contacts" ? "Contacts" : l.kind === "status" ? "Status" : "List"} "${l.name}" [${l.id}] ${l.folder_id ? "project" : "team"}: ${shown.join(", ") || "(empty)"}`;
      })
      .join("\n");

  server.registerTool(
    "list_tags",
    {
      title: "List the team's tags",
      description:
        "List the tag lists a sheet can use: the team's lists, the project's lists, the statuses and the contacts (people outside the team), each with its tags and ids. Pass a sheet_id or a folder to include that project's lists.",
      inputSchema: z.object({
        sheet_id: sheetId.optional(),
        folder: z.string().max(400).optional().describe("A project path or folder id, to include its lists."),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ sheet_id, folder }) =>
      guard(async () => {
        const q = sheet_id ? `?sheet=${encodeURIComponent(sheet_id)}` : folder ? `?folder=${encodeURIComponent((await folderId(folder)).id)}` : "";
        const data = await api<{ lists: TagList[]; tags: Tag[] }>("GET", `/tags${q}`);
        return ok(listsText(data) || "No lists yet.", { lists: data.lists, tags: data.tags });
      }),
  );

  server.registerTool(
    "save_tag",
    {
      title: "Add or change a tag",
      description:
        'Add a tag to a list, or rename or recolour one (it changes in every sheet). A list that does not exist is created (in the project when you pass folder). For a person outside the team, use the list "Contacts" with fields role, email, phone.',
      inputSchema: z.object({
        list: z.string().min(1).max(200).describe('List name or id, e.g. "Lieux" or "Contacts".'),
        name: z.string().min(1).max(200).describe("The tag's name (its new name when you pass tag_id)."),
        tag_id: z.string().max(64).optional().describe("Change this existing tag instead of adding one."),
        color: z.enum(COLORS).optional(),
        fields: z.object({ role: z.string().max(200).optional(), email: z.string().max(200).optional(), phone: z.string().max(60).optional() }).optional().describe("Contacts only."),
        folder: z.string().max(400).optional().describe("Project of a new list. Leave out for a team list."),
      }),
    },
    async ({ list, name, tag_id, color, fields, folder }) =>
      guard(async () => {
        if (tag_id) {
          const { tag } = await api<{ tag: Tag }>("PATCH", `/tags/${encodeURIComponent(tag_id)}`, { name, color, fields });
          return ok(`Tag "${tag.name}" [${tag.id}] saved. It shows this way in every sheet.`, { tag });
        }
        const where = folder ? await folderId(folder) : null;
        const data = await api<{ lists: TagList[] }>("GET", `/tags${where ? `?folder=${encodeURIComponent(where.id)}` : ""}`);
        const norm = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();
        let target = data.lists.find((l) => l.id === list) ?? data.lists.find((l) => norm(l.name) === norm(list));
        let made = "";
        if (!target) {
          target = (await api<{ list: TagList }>("POST", "/tags/lists", { name: list, folder_id: where?.id })).list;
          made = ` New list "${target.name}" (${where ? "project" : "team"}).`;
        }
        const { tag } = await api<{ tag: Tag }>("POST", `/tags/lists/${target.id}/tags`, { name, color, fields });
        return ok(`Tag "${tag.name}" [${tag.id}] in "${target.name}".${made}`, { tag, list: target });
      }),
  );
}
