import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Theme, ThemeClient } from "./themes.js";

export const THEME_INSTRUCTIONS = `Themes dress pages, decks and documents in a team's colours, fonts and logo. They live on the team's server, so everyone uses the same ones. Call list_themes to see them and which one applies to the team and to each project. create_deck uses the project's theme by itself; pass theme only when the person asks for another one. A free HTML page published with publish_page gets the theme of its project (else the team's) by itself, as CSS variables: var(--theme-bg), var(--theme-text), var(--theme-muted), var(--theme-accent), var(--theme-on-accent), var(--theme-line), var(--theme-chart-1) to -6, var(--theme-font-titles), var(--theme-font-body), var(--theme-title-weight), var(--theme-title-tracking), and var(--theme-logo) (use it as a background-image). Write the page's CSS with these variables instead of fixed colours and fonts, so it follows the brand; call read_theme for its guidance. Add <meta name="dada-theme" content="none"> only when the person wants a page outside the brand.
To make a theme (from a brand guide, a website, a Figma file), call save_theme, then add_theme_file for the logo and fonts, then show it with a short test deck. A theme you make is a draft: an admin approves it in Settings > Themes before it can become the team's or a project's theme. Never claim it is approved.`;

const colorsSchema = z
  .object({
    background: z.string().describe("Page or slide background, e.g. #FFFFFF."),
    text: z.string().describe("Main text colour."),
    muted: z.string().describe("Secondary text (captions, page numbers)."),
    accent: z.string().describe("The brand colour, used sparingly."),
    on_accent: z.string().describe("Text on top of the accent colour."),
    line: z.string().describe("Thin lines and borders, e.g. rgba(0,0,0,.12)."),
    chart: z.array(z.string()).max(8).optional().describe("3 to 6 colours for charts, in order."),
  })
  .partial();

const specSchema = z
  .object({
    base: z.enum(["clair", "dada", "nuit", "papier"]).optional().describe("Built-in theme whose small details it keeps (shapes on title slides, bullets)."),
    colors: colorsSchema.optional().describe("Colours as #RRGGBB or rgba(). Only the ones to change."),
    fonts: z
      .object({
        titles: z.string().describe('One font family name, e.g. "Söhne". Upload its file with add_theme_file, or it falls back to a system font.'),
        body: z.string().describe("One font family name for text."),
        title_weight: z.number().int().min(100).max(900),
        title_tracking: z.string().describe('Letter spacing of titles, e.g. "-0.02em".'),
      })
      .partial()
      .optional(),
    logo: z
      .object({ place: z.enum(["bottom-right", "bottom-left", "top-right", "top-left", "none"]).describe("Where the logo goes on each slide.") })
      .partial()
      .optional()
      .describe("Logo files are added with add_theme_file. Here only where it goes."),
    guidance: z.string().max(2000).nullable().optional().describe("A few lines for agents: tone, what to avoid, how to use the accent. null removes it."),
  })
  .describe("Only what differs from the theme it starts from (or from the current version).");

export function registerThemeTools(server: McpServer, themes: ThemeClient): void {
  server.registerTool(
    "list_themes",
    {
      title: "List themes",
      description: "List the team's themes (built-in, drafts and approved), and which one applies to the team and to each project.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true },
    },
    async () =>
      guard(async () => {
        const r = await themes.list();
        const name = (id: string) => r.themes.find((t) => t.id === id)?.name ?? id;
        const lines = r.themes.map(
          (t) => `- "${t.name}" [id ${t.id}] ${label(t.status)}${t.locked && t.status !== "builtin" ? ", locked" : ""}, version ${t.version}${t.id === r.team ? " — the team's theme" : ""}: ${t.description}`,
        );
        lines.push("", `Team theme: ${name(r.team)}.`);
        for (const f of r.folders) lines.push(`Project or folder "${f.path}": ${name(f.theme_id)}.`);
        return { content: [{ type: "text", text: lines.join("\n") }], structuredContent: r };
      }),
  );

  server.registerTool(
    "read_theme",
    {
      title: "Read a theme",
      description:
        "Read a whole theme: colours, fonts, logo and image addresses, and guidance for agents. Without theme, reads the one that applies (to folder if given, else the team's). Use it before writing a free HTML page.",
      inputSchema: z.object({
        theme: z.string().optional().describe("Theme id or name."),
        folder: z.string().optional().describe("A project or folder path or id: reads the theme that applies there."),
        version: z.number().int().optional().describe("An older version."),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ theme, folder, version }) =>
      guard(async () => {
        const t = version && theme ? await themes.get(theme, version) : theme && !folder ? await themes.get(theme) : await themes.resolve({ theme, folder });
        return { content: [{ type: "text", text: describe(t) }], structuredContent: { ...t } };
      }),
  );

  server.registerTool(
    "save_theme",
    {
      title: "Create or change a theme",
      description:
        "Create a theme (give name, and based_on to start from another one), or save a new version of a draft (give theme). Send only what changes. A theme you create is a draft until an admin approves it in the app. Approved themes cannot be changed here: copy them with based_on.",
      inputSchema: z.object({
        theme: z.string().optional().describe("The draft to change (id or name). Omit to create one."),
        name: z.string().max(60).optional().describe("Name, e.g. the client or brand. Needed to create."),
        description: z.string().max(300).optional().describe("One sentence on its look."),
        based_on: z.string().optional().describe("When creating: the theme to start from. Default clair."),
        spec: specSchema.optional(),
        expected_version: z.number().int().optional().describe("The version you read, to avoid overwriting someone's change."),
      }),
    },
    async ({ theme, name, description, based_on, spec, expected_version }) =>
      guard(async () => {
        let t: Theme;
        if (theme) t = await themes.update(theme, { name, description, spec, expected_version });
        else {
          if (!name) throw new Error("Give a name to create a theme, or theme to change one.");
          t = await themes.create({ name, description, based_on, spec });
        }
        const verb = theme ? `Saved version ${t.version} of` : "Created";
        return {
          content: [{ type: "text", text: `${verb} "${t.name}" [id ${t.id}], ${label(t.status)}. An admin approves it in Settings > Themes before it can become the team's or a project's theme.\n\n${describe(t)}` }],
          structuredContent: { ...t },
        };
      }),
  );

  server.registerTool(
    "add_theme_file",
    {
      title: "Add a logo, font or image to a theme",
      description:
        "Store a logo, font (WOFF2) or image (SVG, PNG, JPG, WebP, up to 5 MB) on the team's server, from a public https address or base64 data. With theme and use_as, it is also put in that draft theme (a new version).",
      inputSchema: z.object({
        url: z.string().optional().describe("A public https address of the file."),
        data_base64: z.string().optional().describe("The file itself, base64 (when there is no address)."),
        theme: z.string().optional().describe("The draft theme to put it in (id or name)."),
        use_as: z.enum(["logo", "logo_dark", "mark", "cover", "pattern", "font"]).describe("logo: on every slide; logo_dark: for dark backgrounds; mark: small square symbol; cover: background of title slides; pattern; font."),
        font_family: z.string().optional().describe("For a font: its family name, e.g. \"Söhne\"."),
        font_weight: z.string().optional().describe('For a font: "400", or "100 900" for a variable font.'),
        font_style: z.enum(["normal", "italic"]).optional(),
      }),
    },
    async ({ url, data_base64, theme, use_as, font_family, font_weight, font_style }) =>
      guard(async () => {
        if (!url && !data_base64) throw new Error("Send url or data_base64.");
        const kind = use_as === "font" ? "font" : use_as;
        const file = await themes.addFile({ kind, url, data_base64 });
        if (!theme) return { content: [{ type: "text", text: `Stored (${Math.round(file.bytes / 1024)} KB): ${file.url}` }], structuredContent: { ...file } };

        const current = await themes.get(theme);
        let spec: Record<string, unknown>;
        if (use_as === "font") {
          if (!font_family) throw new Error("Give font_family for a font.");
          const files = (current.spec.fonts.files ?? []).filter((f) => !(f.family === font_family && (f.weight ?? "400") === (font_weight ?? "400") && (f.style ?? "normal") === (font_style ?? "normal")));
          files.push({ family: font_family, url: file.url, ...(font_weight ? { weight: font_weight } : {}), ...(font_style ? { style: font_style } : {}) });
          spec = { fonts: { files } };
        } else if (use_as === "logo") spec = { logo: { url: file.url } };
        else if (use_as === "logo_dark") spec = { logo: { url_dark: file.url } };
        else if (use_as === "mark") spec = { logo: { mark_url: file.url } };
        else spec = { images: { [use_as]: file.url } };
        const t = await themes.update(current.id, { spec, expected_version: current.version });
        const hint = use_as === "font" && ![t.spec.fonts.titles, t.spec.fonts.body].includes(font_family!) ? ` Set fonts.titles or fonts.body to "${font_family}" with save_theme to use it.` : "";
        return {
          content: [{ type: "text", text: `Added to "${t.name}" as ${use_as} (version ${t.version}).${hint}` }],
          structuredContent: { file, theme: t },
        };
      }),
  );
}

const label = (status: string) => (status === "builtin" ? "built-in" : status === "draft" ? "draft (not approved yet)" : "approved");

function describe(t: Theme): string {
  const s = t.spec;
  const lines = [
    `"${t.name}" [id ${t.id}], ${label(t.status)}, version ${t.version}${t.applied_from ? ` (applies from: ${t.applied_from})` : ""}`,
    t.description,
    `Colours: background ${s.colors.background}, text ${s.colors.text}, muted ${s.colors.muted}, accent ${s.colors.accent}, on accent ${s.colors.on_accent}, lines ${s.colors.line}${s.colors.chart?.length ? `, charts ${s.colors.chart.join(" ")}` : ""}.`,
    `Fonts: titles "${s.fonts.titles}"${s.fonts.title_weight ? ` ${s.fonts.title_weight}` : ""}, text "${s.fonts.body}".${s.fonts.files?.length ? ` Font files: ${s.fonts.files.map((f) => `${f.family} ${f.weight ?? "400"} ${f.url}`).join(", ")}.` : ""}`,
  ];
  if (s.logo?.url) lines.push(`Logo: ${s.logo.url} (${s.logo.place ?? "bottom-right"})${s.logo.url_dark ? `, for dark backgrounds ${s.logo.url_dark}` : ""}.`);
  if (s.images?.cover) lines.push(`Cover image: ${s.images.cover}.`);
  if (s.guidance) lines.push(`Guidance: ${s.guidance}`);
  lines.push(`In a free HTML page, use these values. Logos and images can be shown with <img> at their address.`);
  return lines.filter(Boolean).join("\n");
}

async function guard(fn: () => Promise<CallToolResult>): Promise<CallToolResult> {
  try {
    return await fn();
  } catch (error) {
    return { isError: true, content: [{ type: "text", text: `Dada Page could not do this: ${error instanceof Error ? error.message : String(error)}` }] };
  }
}
