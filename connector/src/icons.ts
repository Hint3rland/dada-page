import type { McpServer } from "@modelcontextprotocol/server";

/**
 * Icons shown by Claude, ChatGPT and other agents: the Dada Page logo next to the connector, and on
 * each tool the icon of its format (Web, Deck, Doc, Sheet, Canvas), in the same colours and drawing
 * as in the app. Each icon comes as a PNG (most apps show PNG only) and as an SVG.
 */
export interface Icon {
  src: string;
  mimeType?: string;
  sizes?: string[];
  theme?: "light" | "dark";
}

export type IconName = "logo" | "web" | "deck" | "doc" | "sheet" | "canvas" | "task" | "folder";

/** The official logo: night tile, coral half ring, cream half disc. */
const LOGO_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 240"><rect width="240" height="240" rx="54" fill="#17132B"/><g transform="translate(-55 -56) scale(1.45)"><path fill="#D9634C" d="M88.895 66.523L102.353 62.664A60 60 0 0 1 135.429 178.016L121.972 181.874L117.415 165.983A30 30 0 0 0 102.663 114.539Z"/><path fill="#F4F3EF" d="M102.663 114.539A30 30 0 1 0 117.415 165.983Z"/></g></svg>`;

/** Line drawings on an 18 x 18 grid, the same as the app's icons. */
const DRAWINGS: Record<Exclude<IconName, "logo">, { color: string; paths: string }> = {
  web: { color: "#d9634c", paths: `<path d="M 6.5 4.75 L 3.25 8.125 A 1.25 1.25 0 0 0 3.25 9.875 L 6.5 13.25"/><path d="M 11.5 4.75 L 14.75 8.125 A 1.25 1.25 0 0 1 14.75 9.875 L 11.5 13.25"/><path d="M 9 3.375 V 14.625"/>` },
  deck: { color: "#2f6fe0", paths: `<path d="M 4.375 5.875 H 11.625 A 2 2 0 0 1 13.625 7.875 V 13.625 A 2 2 0 0 1 11.625 15.625 H 4.375 A 2 2 0 0 1 2.375 13.625 V 7.875 A 2 2 0 0 1 4.375 5.875 Z"/><path d="M 5.375 5.875 V 3.875 A 1.5 1.5 0 0 1 6.875 2.375 H 14.125 A 1.5 1.5 0 0 1 15.625 3.875 V 11.125 A 1.5 1.5 0 0 1 14.125 12.625 H 13.625"/>` },
  doc: { color: "#c8900e", paths: `<path d="M 5.625 2.375 L 12.375 2.375 A 2.25 2.25 0 0 1 14.625 4.625 L 14.625 13.375 A 2.25 2.25 0 0 1 12.375 15.625 L 5.625 15.625 A 2.25 2.25 0 0 1 3.375 13.375 L 3.375 4.625 A 2.25 2.25 0 0 1 5.625 2.375 Z"/><path d="M 6.375 6.25 H 11.625"/><path d="M 6.375 9 H 11.625"/><path d="M 6.375 11.75 H 9.625"/>` },
  sheet: { color: "#2f9e5b", paths: `<path d="M 4.625 3.375 L 13.375 3.375 A 2.25 2.25 0 0 1 15.625 5.625 L 15.625 12.375 A 2.25 2.25 0 0 1 13.375 14.625 L 4.625 14.625 A 2.25 2.25 0 0 1 2.375 12.375 L 2.375 5.625 A 2.25 2.25 0 0 1 4.625 3.375 Z"/><path d="M 2.375 6.875 H 15.625"/><path d="M 6.625 6.875 V 14.625"/><path d="M 2.375 10.75 H 15.625"/>` },
  canvas: { color: "#8b5cf6", paths: `<path d="M 3.625 2.375 H 7.625 A 1.25 1.25 0 0 1 8.875 3.625 V 7.625 A 1.25 1.25 0 0 1 7.625 8.875 H 3.625 A 1.25 1.25 0 0 1 2.375 7.625 V 3.625 A 1.25 1.25 0 0 1 3.625 2.375 Z"/><path d="M 10.125 12.875 A 2.75 2.75 0 1 0 15.625 12.875 A 2.75 2.75 0 1 0 10.125 12.875 Z"/><path d="M 8.875 5.625 H 10.875 A 2 2 0 0 1 12.875 7.625 V 10.125"/>` },
  task: { color: "#17132b", paths: `<path d="M 3.875 9.375 L 6.25 11.75 A 1.125 1.125 0 0 0 7.75 11.75 L 14.125 5.375"/>` },
  folder: { color: "#17132b", paths: `<path d="M 4.625 3.375 L 6.5 3.375 A 1.25 1.25 0 0 1 7.375 3.75 L 7.875 4.25 A 1.25 1.25 0 0 0 8.75 4.625 L 13.375 4.625 A 2.25 2.25 0 0 1 15.625 6.875 L 15.625 12.375 A 2.25 2.25 0 0 1 13.375 14.625 L 4.625 14.625 A 2.25 2.25 0 0 1 2.375 12.375 L 2.375 5.625 A 2.25 2.25 0 0 1 4.625 3.375 Z"/>` },
};

/** The SVG of an icon: the logo, or a coloured tile with the format's line drawing in white. */
export function iconSvg(name: IconName): string {
  if (name === "logo") return LOGO_SVG;
  const { color, paths } = DRAWINGS[name];
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="${color}"/><g transform="translate(4.5 4.5) scale(1.278)" fill="none" stroke="#fff" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${paths}</g></svg>`;
}

export const ICON_NAMES: IconName[] = ["logo", "web", "deck", "doc", "sheet", "canvas", "task", "folder"];

/**
 * The icons of one name. With a public address: the PNG (made by scripts/make-icons.ts) and the SVG,
 * served at <public base>/icons/<name>.png and .svg. Without one: the SVG inline, as a data: address.
 */
export function icons(name: IconName, publicBase?: string): Icon[] {
  if (!publicBase) return [{ src: `data:image/svg+xml;base64,${Buffer.from(iconSvg(name)).toString("base64")}`, mimeType: "image/svg+xml", sizes: ["any"] }];
  const base = `${publicBase.replace(/\/+$/, "")}/icons/${name}`;
  return [
    { src: `${base}.png`, mimeType: "image/png", sizes: ["256x256"] },
    { src: `${base}.svg`, mimeType: "image/svg+xml", sizes: ["any"] },
  ];
}

/** Which icon a tool shows: its format, or the logo for tools that serve the whole space. */
export function toolIcon(tool: string): IconName {
  if (/^(publish_page|edit_page|undo_change|list_pages|read_comments|read_page_data|write_page_data|check_page_requests|answer_page_request)$/.test(tool)) return "web";
  if (/deck/.test(tool)) return "deck";
  if (/canvas|area$|^place_page$/.test(tool)) return "canvas";
  if (/sheet|tag$|tags$/.test(tool) && !/tag_media/.test(tool)) return "sheet";
  if (/document|content|block|^(add_page|rename_page|delete_page|list_comments|reply_comment|list_suggestions|suggest_edit|resolve_suggestion|accept_suggestion|reject_suggestion|set_document_font)$/.test(tool)) return "doc";
  if (/task|proposal|check_project/.test(tool)) return "task";
  if (/folder|library|set$|tab$|cover$/.test(tool)) return "folder";
  return "logo";
}

/**
 * Makes every tool registered on this server carry the icon of its format.
 * Call it right after creating the server, before any tool is registered.
 */
export function withToolIcons(server: McpServer, publicBase?: string): McpServer {
  const register = server.registerTool.bind(server) as (...args: unknown[]) => unknown;
  (server as unknown as { registerTool: (...args: unknown[]) => unknown }).registerTool = (name: unknown, config: unknown, ...rest: unknown[]) => {
    const c = (config ?? {}) as { icons?: Icon[] };
    return register(name, { ...c, icons: c.icons ?? icons(toolIcon(String(name)), publicBase) }, ...rest);
  };
  return server;
}
