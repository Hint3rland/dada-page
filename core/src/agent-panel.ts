import { createHmac } from "node:crypto";
import { Readable } from "node:stream";
import express from "express";
import type { Request, Response } from "express";
import type { Store, User } from "./db.ts";
import { tr } from "./lang/index.ts";

/**
 * The agent panel: a chat with your own agent, shown next to the pages (split screen), with no frame.
 *
 * An agent service (any web app that follows this small contract) serves a script, `/dada-panel.js`,
 * that draws its chat inside an element of our page. The browser never calls that service directly:
 * everything goes through `/id/agent/…` here. We add who is signed in and sign the request with a secret
 * we share with the service (HMAC-SHA256), so the service knows the person without a second sign-in.
 *
 * Signed text: `${ts}\n${email}\n${METHOD}\n${path?query}` (ts in seconds). Headers: x-dada-email,
 * x-dada-ts, x-dada-sig. The service checks the signature and how recent it is.
 *
 * Settings: DADA_AGENT_PANEL_URL (the service, https), DADA_AGENT_PANEL_SECRET, and
 * DADA_AGENT_PANEL_NAME (the name people see, "Agent" by default). Without the first two, no panel.
 */

export interface AgentPanelConfig {
  url: string;
  secret: string;
  name: string;
}

export function agentPanelConfig(env: NodeJS.ProcessEnv = process.env): AgentPanelConfig | null {
  const url = (env["DADA_AGENT_PANEL_URL"] ?? "").trim().replace(/\/+$/, "");
  const secret = (env["DADA_AGENT_PANEL_SECRET"] ?? "").trim();
  if (!url || !secret) return null;
  if (!/^https?:\/\//.test(url)) throw new Error("DADA_AGENT_PANEL_URL must start with https://");
  return { url, secret, name: (env["DADA_AGENT_PANEL_NAME"] ?? "").trim() || tr("Agent") };
}

export function agentPanelSignature(secret: string, ts: string, email: string, method: string, path: string): string {
  return createHmac("sha256", secret).update(`${ts}\n${email}\n${method.toUpperCase()}\n${path}`).digest("hex");
}

// Only these paths of the service are reachable from the browser. dada-panel.json: { "build": "…" }, the build of the
// chat in service; when it is not the one in the tab (`DadaAgentPanel.build`), the menu offers to reload. api/billing: the plans the agent sells,
// shown in Réglages > Abonnement, and the links to pay (checkout) or manage the card (portal). plans: the
// agent's own page to choose a plan, opened by « Changer » in Réglages > Abonnement.
const ALLOWED = /^\/(dada-panel\.js(on)?(\?|$)|api\/(chat|conversation|images|dada\/session)(\/|\?|$)|api\/billing(\/(checkout|portal))?(\?|$)|plans(\?|$))/;
// Headers we pass on, both ways. Never cookies: the service has its own.
const UP = ["content-type", "accept", "accept-language"];
const DOWN = ["content-type", "cache-control", "content-length", "x-vercel-ai-ui-message-stream", "x-accel-buffering"];

/** The team's own people: active, not a guest, not a support account. */
export function usesTeamAgent(store: Store, user: User): boolean {
  const ws = store.firstWorkspace();
  const member = ws ? store.membership(ws.id, user.id) : null;
  if (!member || member.status !== "active" || member.role === "guest") return false;
  const support = store.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'support_grants'").get();
  return !support || !store.db.prepare("SELECT 1 FROM support_grants WHERE user_id = ?").get(user.id);
}

export function agentPanelRoutes(deps: {
  config: AgentPanelConfig | null;
  currentUser: (req: Request) => User | null;
  /**
   * May this person use the agent? The agent works with the whole team's pages, so someone invited into a
   * few projects only (a guest) must not reach them through it. Everyone signed in when left out.
   */
  allowed?: (user: User) => boolean;
  sameOrigin: express.RequestHandler;
  fetchImpl?: typeof fetch;
}): express.Router {
  const router = express.Router();
  const doFetch = deps.fetchImpl ?? fetch;
  const allowed = deps.allowed ?? (() => true);

  // What the page needs to know before it draws the split screen.
  router.get("/id/agent/config", (req, res) => {
    const user = deps.currentUser(req);
    res.set("cache-control", "no-store");
    res.json(deps.config && user && allowed(user) ? { enabled: true, name: deps.config.name } : { enabled: false });
  });

  const pass = async (req: Request, res: Response) => {
    const cfg = deps.config;
    if (!cfg) return res.status(404).json({ error: "NO_AGENT_PANEL" });
    const user = deps.currentUser(req);
    if (!user) return res.status(401).json({ error: "SIGNED_OUT" });
    if (!allowed(user)) return res.status(403).json({ error: "NO_ACCESS", email: user.email.toLowerCase() });
    const path = req.originalUrl.slice("/id/agent".length) || "/";
    if (!ALLOWED.test(path)) return res.status(404).json({ error: "NOT_FOUND" });
    const ts = String(Math.floor(Date.now() / 1000));
    const email = user.email.toLowerCase();
    const headers: Record<string, string> = {
      "x-dada-email": email,
      "x-dada-ts": ts,
      "x-dada-sig": agentPanelSignature(cfg.secret, ts, email, req.method, path),
    };
    for (const h of UP) {
      const v = req.get(h);
      if (v) headers[h] = v;
    }
    const hasBody = req.method !== "GET" && req.method !== "HEAD";
    const ctrl = new AbortController();
    res.on("close", () => ctrl.abort());
    let up: globalThis.Response;
    try {
      up = await doFetch(`${cfg.url}${path}`, {
        method: req.method,
        headers,
        body: hasBody ? (Readable.toWeb(req) as ReadableStream) : undefined,
        signal: ctrl.signal,
        redirect: "manual",
        ...(hasBody ? { duplex: "half" } : {}),
      } as RequestInit);
    } catch {
      if (!res.headersSent) res.status(502).json({ error: "AGENT_UNREACHABLE" });
      return;
    }
    res.status(up.status);
    for (const h of DOWN) {
      const v = up.headers.get(h);
      if (v) res.set(h, v);
    }
    if (!up.body) return res.end();
    // Streamed as it comes: the chat answers word by word.
    const reader = up.body.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        res.write(value);
      }
    } catch {
      // The person closed the page, or the service stopped: nothing more to send.
    }
    res.end();
  };

  router.get(/^\/id\/agent\/.+/, pass);
  router.post(/^\/id\/agent\/.+/, deps.sameOrigin, pass);
  return router;
}
