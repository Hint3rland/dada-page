/**
 * Settings, read once from environment variables.
 *
 * DADA_PUBLIC_URL     the public HTTPS address of the app, e.g. https://pages.example.com
 * DADA_MODE           "selfhost" (default: one team, no billing) or "hosted" (sign-up and subscriptions)
 * DADA_DATA_DIR       where the SQLite database lives (default ./data)
 * DADA_OWNER_EMAIL    optional: the email of the first owner. When set, only this email can finish setup.
 * DADA_INTERNAL_SECRET  shared secret for calls between Dada services on the private network
 * ARTIFACT_SERVER_INTERNAL_URL  optional: how core reaches artifact-server's public origin from inside
 *                     the network (defaults to DADA_PUBLIC_URL)
 * DADA_CONTENT_DOMAIN the separate domain that serves page content, e.g. dadapage.com (pages live on its subdomains)
 * DADA_EMBED_ORIGINS  optional: other sites that show Dada pages in a frame (spaces between them), e.g.
 *                     https://portal.example.com. They may turn on « annoter pour l'agent » and receive the notes.
 * DADA_CIMD           "off" turns off sign-in by Client ID Metadata Document (MCP 2026-07-28's way for agents). On by default.
 * DADA_CIMD_HOSTS     optional: only agents whose client_id is on these hosts (spaces or commas; "*.example.com" for subdomains)
 * PORT                default 4000
 */
export type Mode = "selfhost" | "hosted";

export interface Config {
  publicUrl: string;
  issuer: string;
  mode: Mode;
  dataDir: string;
  ownerEmail: string | null;
  internalSecret: string | null;
  /** The connector on the private network; core forwards the deck editor to it. */
  connectorInternalUrl: string;
  artifactServerUrl: string;
  connectorResource: string | null;
  contentDomain: string | null;
  port: number;
  /** Extra redirect URIs allowed for first-party clients, for local tests. */
  devRedirects: string[];
  /** Sites (origins) that show Dada pages in a frame and may ask for annotations (DADA_EMBED_ORIGINS). */
  embedOrigins: string[];
  /** Agents that sign in with a Client ID Metadata Document (an https client_id). Default: on, any public host. */
  cimd?: { enabled: boolean; hosts: string[] };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const publicUrl = (env.DADA_PUBLIC_URL ?? "").trim().replace(/\/+$/, "");
  if (!publicUrl) throw new Error("DADA_PUBLIC_URL is required, e.g. https://pages.example.com");
  const url = new URL(publicUrl);
  const local = ["localhost", "127.0.0.1"].includes(url.hostname);
  if (url.protocol !== "https:" && !local) throw new Error("DADA_PUBLIC_URL must use https");
  const mode = (env.DADA_MODE ?? "selfhost").trim() as Mode;
  if (mode !== "selfhost" && mode !== "hosted") throw new Error('DADA_MODE must be "selfhost" or "hosted"');
  return {
    publicUrl,
    issuer: `${publicUrl}/id`,
    mode,
    dataDir: env.DADA_DATA_DIR?.trim() || "./data",
    ownerEmail: env.DADA_OWNER_EMAIL?.trim().toLowerCase() || null,
    internalSecret: env.DADA_INTERNAL_SECRET?.trim() || null,
    connectorInternalUrl: (env.DADA_CONNECTOR_INTERNAL_URL?.trim() || "http://connector:3001").replace(/\/+$/, ""),
    artifactServerUrl: (env.ARTIFACT_SERVER_INTERNAL_URL?.trim() || publicUrl).replace(/\/+$/, ""),
    connectorResource: env.CONNECTOR_RESOURCE_URL?.trim() || `${publicUrl}/connect/mcp`,
    contentDomain: env.DADA_CONTENT_DOMAIN?.trim().toLowerCase().replace(/^\*\./, "") || null,
    port: parseInt(env.PORT ?? "4000", 10),
    devRedirects: (env.DADA_DEV_REDIRECTS ?? "").split(",").map((s) => s.trim()).filter(Boolean),
    embedOrigins: parseEmbedOrigins(env.DADA_EMBED_ORIGINS),
    cimd: {
      enabled: (env.DADA_CIMD ?? "").trim().toLowerCase() !== "off",
      hosts: (env.DADA_CIMD_HOSTS ?? "").split(/[\s,]+/).map((h) => h.trim().toLowerCase()).filter(Boolean),
    },
  };
}

/** The https origins in DADA_EMBED_ORIGINS (spaces or commas between them); anything else is left out. */
export function parseEmbedOrigins(value: string | undefined): string[] {
  const out: string[] = [];
  for (const part of (value ?? "").split(/[\s,]+/)) {
    if (!part) continue;
    try {
      const u = new URL(part);
      const local = ["localhost", "127.0.0.1"].includes(u.hostname);
      if ((u.protocol === "https:" || (local && u.protocol === "http:")) && !out.includes(u.origin)) out.push(u.origin);
    } catch {
      // not an address: skip it
    }
  }
  return out;
}
