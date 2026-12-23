import { createMcpExpressApp } from "@modelcontextprotocol/express";
import { toNodeHandler } from "@modelcontextprotocol/node";
import { createMcpHandler } from "@modelcontextprotocol/server";
import cors from "cors";
import express, { type Request, type RequestHandler, type Response } from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ArtifactServerClient } from "./artifact-server.js";
import { clientForPerson, setupAuth, signedInUser, TokenExchange } from "./auth.js";
import { BugSink } from "./bug-reports.js";
import { createServer } from "./server.js";
import { loadGuides } from "./skills.js";
import { WriteBridge } from "./write-bridge.js";
import { LibraryClient } from "./library.js";
import { setThemeFilesBase, ThemeClient } from "./themes.js";
import { mountDeckEditor } from "./deck-editor.js";
import { mountExportSource } from "./export-source.js";
import { MediaClient } from "./media-tools.js";
import { SetupClient } from "./setup-tools.js";
import { DadalandClient } from "./dadaland-tools.js";
import { SourceClient } from "./source-tools.js";
import { UsageMeter } from "./usage.js";
import { ICON_NAMES, iconSvg, type IconName } from "./icons.js";

/**
 * Runs the Dada Page connector as a remote MCP server over HTTP.
 * One address for Claude, ChatGPT and other agents: pages and decks (artifact-server),
 * documents (Dada Write), the skills, and bug reports.
 *
 * Settings (environment variables):
 *   ARTIFACT_SERVER_URL     the artifact-server instance, e.g. https://artifacts.example.com
 *   ARTIFACT_SERVER_TOKEN   a service token for it (never commit it)
 *   ARTIFACT_PROJECT_ID     optional project to publish into
 *   WRITE_MCP_URL           optional: Dada Write's agent endpoint, e.g. http://write:3002/mcp
 *   SKILLS_DIR              folder of skills (default: the repository's skills/)
 *   DATA_DIR                where bug reports are kept (default ./data)
 *   BUG_GITHUB_REPO         optional "owner/repo": each bug report also opens an issue there
 *   BUG_GITHUB_TOKEN        token allowed to open issues in that repository
 *   OAUTH_ISSUER            optional: the sign-in server (Dada Page core). Turns sign-in on.
 *   CONNECTOR_RESOURCE_URL  with OAUTH_ISSUER: this endpoint's public URL, e.g. https://pages.example.com/connect/mcp
 *   DADA_INTERNAL_SECRET    optional, with OAUTH_ISSUER: trade the person's token for an artifact-server one, so pages show who made them
 *   LIBRARY_URL             optional: core's address for projects, folders and the token exchange, e.g. http://core:4000/id (default: OAUTH_ISSUER)
 *   LIBRARY_USER            optional, without sign-in: whose library to use (email); default the owner. Needs DADA_INTERNAL_SECRET.
 *   CONNECTOR_SECRET        optional, without sign-in: the endpoint becomes /mcp/<secret>
 *   DECK_EDITOR_BASE        optional: where people edit a deck's text (default <OAUTH_ISSUER>/deck/)
 *   FRAME_DOMAINS           optional, comma-separated origins the decision card may load media from
 *   DADA_ORG_NAME           optional, hosted offer: the organisation's name, told to the agent
 *   DADA_WEBSITE_URL        optional: the website shown next to the connector in the agent's list (default https://dadapage.com, or the organisation's)
 *   CONNECTOR_BODY_LIMIT    optional: the biggest request an agent may send (default 16mb; Express's own default is 100kb)
 *   PORT                    default 3001
 */
const HERE = path.dirname(fileURLToPath(import.meta.url));
const env = (name: string) => process.env[name]?.trim() || undefined;

const artifactConfig = {
  baseUrl: required("ARTIFACT_SERVER_URL"),
  token: required("ARTIFACT_SERVER_TOKEN"),
  projectId: env("ARTIFACT_PROJECT_ID"),
};
const serviceClient = new ArtifactServerClient(artifactConfig);
const frameDomains = (env("FRAME_DOMAINS") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
const guides = await loadGuides(env("SKILLS_DIR") ?? path.join(HERE, "..", "..", "skills"));
const bugs = new BugSink({
  dataDir: env("DATA_DIR") ?? path.join(HERE, "..", "data"),
  githubRepo: env("BUG_GITHUB_REPO"),
  githubToken: env("BUG_GITHUB_TOKEN"),
  // Reports go to core's "Signalements" page when core is reachable on the private network.
  core: (env("LIBRARY_URL") ?? env("OAUTH_ISSUER")) && env("DADA_INTERNAL_SECRET") ? { url: (env("LIBRARY_URL") ?? env("OAUTH_ISSUER"))!, secret: env("DADA_INTERNAL_SECRET")! } : undefined,
});
// Tool-call counts (no content) for core's "Utilisation" page.
const usageCore = (env("LIBRARY_URL") ?? env("OAUTH_ISSUER")) && env("DADA_INTERNAL_SECRET") ? { url: (env("LIBRARY_URL") ?? env("OAUTH_ISSUER"))!, secret: env("DADA_INTERNAL_SECRET")! } : undefined;
const meter = new UsageMeter(usageCore);
meter.start();
const writeUrl = env("WRITE_MCP_URL");
const write = writeUrl ? new WriteBridge(new URL(writeUrl)) : undefined;

// A page with pictures inlined, a long deck or a big sheet is well over Express's 100 kB default.
// 16 MB matches what core accepts for a proposal (12 MB of content, plus JSON around it).
const app = createMcpExpressApp({ host: "0.0.0.0", jsonLimit: env("CONNECTOR_BODY_LIMIT") ?? "16mb" });
app.use(cors({ exposedHeaders: ["WWW-Authenticate", "Mcp-Session-Id"] }));
app.get("/healthz", (_req: Request, res: Response) => {
  res.json({ ok: true });
});
// The icons the agents' lists show: PNG files, and the SVGs they are made from.
app.get("/icons/:name.svg", (req: Request, res: Response) => {
  const name = String(req.params.name) as IconName;
  if (!ICON_NAMES.includes(name)) return res.status(404).end();
  res.type("image/svg+xml").set("Cache-Control", "public, max-age=604800").send(iconSvg(name));
});
app.use("/icons", express.static(path.join(HERE, "..", "assets", "icons"), { maxAge: "7d" }));

const issuer = env("OAUTH_ISSUER");
const secret = env("CONNECTOR_SECRET");
let mcpPath = secret ? `/mcp/${secret}` : "/mcp";
let auth: RequestHandler = (_req, _res, next) => next();
if (issuer) {
  const resourceUrl = new URL(required("CONNECTOR_RESOURCE_URL"));
  auth = await setupAuth(app, {
    issuer,
    resourceUrl,
    keys: env("DADA_INTERNAL_SECRET") ? { coreUrl: env("LIBRARY_URL") ?? issuer, secret: env("DADA_INTERNAL_SECRET")! } : undefined,
  });
  mcpPath = "/mcp";
}
const internalSecret = env("DADA_INTERNAL_SECRET");
// Ask core over the internal network when LIBRARY_URL gives it: the public proxy refuses /id/internal/* from outside.
const exchange = issuer && internalSecret ? new TokenExchange({ issuer: env("LIBRARY_URL") ?? issuer, secret: internalSecret }) : undefined;

/** With sign-in and token exchange on, artifact-server acts as the person; otherwise as the connector. */
const artifactClientFor = (personToken: string | undefined): Promise<ArtifactServerClient> =>
  exchange ? clientForPerson(exchange, artifactConfig, personToken) : Promise.resolve(serviceClient);

// This connector's public address without /mcp (https://x.example.com/connect): icons are under it.
const publicBase = env("CONNECTOR_RESOURCE_URL")?.replace(/\/mcp\/?$/, "");
const deckEditorBase = env("DECK_EDITOR_BASE") ?? (issuer ? `${issuer.replace(/\/+$/, "")}/deck/` : undefined);
if (internalSecret) {
  // core forwards the browser editor here (it holds the person's session).
  mountDeckEditor(app, {
    internalSecret,
    editorBase: deckEditorBase,
    clientFor: (token) => new ArtifactServerClient({ ...artifactConfig, token, fileToken: artifactConfig.token }),
  });
  // core reads decks, pages and documents here to export them (Word, PowerPoint, PDF…).
  mountExportSource(app, {
    internalSecret,
    write,
    editorBase: deckEditorBase,
    clientFor: (token) => new ArtifactServerClient({ ...artifactConfig, token, fileToken: artifactConfig.token }),
  });
}

const libraryUrl = env("LIBRARY_URL") ?? issuer;
/** Projects and folders: as the signed-in person, or with the internal secret when sign-in is off. */
function libraryFor(personToken: string | undefined): LibraryClient | undefined {
  if (!libraryUrl) return undefined;
  if (issuer && personToken) return new LibraryClient(libraryUrl, { personToken }, issuer);
  if (internalSecret && !issuer) return new LibraryClient(libraryUrl, { internalSecret, user: env("LIBRARY_USER") });
  return undefined;
}
/** Team themes, with the same access as the library. */
function themesFor(personToken: string | undefined): ThemeClient | undefined {
  if (!libraryUrl) return undefined;
  if (issuer && personToken) return new ThemeClient(libraryUrl, { personToken });
  if (internalSecret && !issuer) return new ThemeClient(libraryUrl, { internalSecret, user: env("LIBRARY_USER") });
  return undefined;
}
/** Images, videos and sounds for pages, with the same access as the library. */
function mediaFor(personToken: string | undefined): MediaClient | undefined {
  if (!libraryUrl) return undefined;
  if (issuer && personToken) return new MediaClient(libraryUrl, { personToken });
  if (internalSecret && !issuer) return new MediaClient(libraryUrl, { internalSecret, user: env("LIBRARY_USER") });
  return undefined;
}
function setupFor(personToken: string | undefined): SetupClient | undefined {
  if (!libraryUrl) return undefined;
  if (issuer && personToken) return new SetupClient(libraryUrl, { personToken });
  if (internalSecret && !issuer) return new SetupClient(libraryUrl, { internalSecret, user: env("LIBRARY_USER") });
  return undefined;
}
/** Dadaland on the team's credits (Réglages > Outils reliés), with the same access as the library. */
function dadalandFor(personToken: string | undefined): DadalandClient | undefined {
  if (!libraryUrl) return undefined;
  if (issuer && personToken) return new DadalandClient(libraryUrl, { personToken });
  if (internalSecret && !issuer) return new DadalandClient(libraryUrl, { internalSecret, user: env("LIBRARY_USER") });
  return undefined;
}
/** The person's linked Drive files and Obsidian notes (Réglages > Outils reliés). */
function sourcesFor(personToken: string | undefined): SourceClient | undefined {
  if (!libraryUrl) return undefined;
  if (issuer && personToken) return new SourceClient(libraryUrl, { personToken });
  if (internalSecret && !issuer) return new SourceClient(libraryUrl, { internalSecret, user: env("LIBRARY_USER") });
  return undefined;
}
setThemeFilesBase(libraryUrl);

/**
 * One server per request, for both protocol eras: 2026-07-28 (stateless, per-request envelope,
 * server/discover, questions to the person by multi round trip) and, for older clients, 2025-era
 * requests served the stateless way they were before.
 */
const mcp = createMcpHandler(
  async ({ authInfo, requestInfo }) => {
    const user = signedInUser(authInfo);
    const userAgent = requestInfo?.headers.get("user-agent") ?? "";
    const caller = {
      userAgent,
      // The agent's own name from its token ("Juliette"), else guessed from the client.
      agent: user?.agent ?? agentName(userAgent),
      agentId: user?.agentId,
      user: user?.email ?? user?.sub,
      workspace: user?.ws,
    };
    return createServer({
      client: await artifactClientFor(authInfo?.token),
      deckEditorBase,
      frameDomains,
      guides,
      bugs,
      write: write ? { bridge: write, tools: await write.tools() } : undefined,
      library: libraryFor(authInfo?.token),
      themes: themesFor(authInfo?.token),
      media: mediaFor(authInfo?.token),
      setup: setupFor(authInfo?.token),
      dadaland: dadalandFor(authInfo?.token),
      sources: sourcesFor(authInfo?.token),
      caller,
      // The agent app only ("Claude", "ChatGPT"), never the name a person gave their agent.
      usage: { meter, client: agentName(userAgent) ?? "autre" },
      publicBase,
      websiteUrl: env("DADA_WEBSITE_URL"),
      organisation: env("DADA_ORG_NAME") ? { name: env("DADA_ORG_NAME")!, url: env("OAUTH_ISSUER")?.replace(/\/id\/?$/, "") } : undefined,
    });
  },
  { onerror: (error) => console.error("MCP error:", error) },
);
const mcpNode = toNodeHandler(mcp, { onerror: (error) => console.error("MCP error:", error) });
// express.json() already read the body: hand it over as is (req.auth goes along as authInfo).
app.all(mcpPath, auth, (req: Request, res: Response) => mcpNode(req, res, req.body));

const port = parseInt(env("PORT") ?? "3001", 10);
app.listen(port, () => {
  console.log(`Dada Page connector on http://localhost:${port}${secret && !issuer ? "/mcp/<secret>" : "/mcp"}`);
  console.log(`  skills: ${[...guides.index.keys()].join(", ") || "none"}`);
  console.log(`  projects and folders: ${libraryUrl ?? "off"}`);
  console.log(`  Dada Write: ${writeUrl ?? "off"}   sign-in: ${issuer ?? "off"}   bug reports: ${bugs.file}${env("BUG_GITHUB_REPO") ? ` + GitHub ${env("BUG_GITHUB_REPO")}` : ""}`);
});

function agentName(userAgent: string): string | undefined {
  const ua = userAgent.toLowerCase();
  if (ua.includes("openai") || ua.includes("chatgpt")) return "ChatGPT";
  if (ua.includes("claude") || ua.includes("anthropic")) return "Claude";
  return undefined;
}

function required(name: string): string {
  const value = env(name);
  if (!value) {
    console.error(`Missing ${name}. See connector/README.md.`);
    process.exit(1);
  }
  return value;
}
