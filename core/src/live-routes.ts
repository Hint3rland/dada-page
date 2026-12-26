import Anthropic from "@anthropic-ai/sdk";
import express, { type Express, type Request, type Response } from "express";
import type { Role, Store, User } from "./db.ts";
import type { Library, Viewer } from "./library.ts";
import { type MediaAccess, writeKeys } from "./media-access.ts";
import { CAPABILITIES, checkScope, Live, LiveError, type Capability, type LiveActor } from "./live.ts";
import { tr } from "./lang/index.ts";

/**
 * HTTP for living pages, under /id/api/live. See live.ts for the model.
 *
 * For the page (through the Dada Page viewer, which relays the page's `dada.*` calls):
 *   GET    /pages/:page/state              who I am, what I allowed, what this install offers
 *   PUT    /pages/:page/consent            {capabilities: ["data", "agent", "ai"]}
 *   GET    /pages/:page/data?prefix=&scope=  current values
 *   GET    /pages/:page/changes?since=N    what changed after sequence N
 *   PUT    /pages/:page/data               {key, value, scope?, if_seq?}
 *   POST   /pages/:page/data/delete        {key, scope?}
 *   POST   /pages/:page/requests           {text, context?}   a question for the agent
 *   GET    /pages/:page/requests?all=1     my questions on this page (all=1: everyone's)
 *   POST   /pages/:page/ai                 {prompt, system?}  an instant answer (only when an AI key is set)
 * For the agent (the connector):
 *   GET    /requests?page=                 open questions across the team's pages
 *   POST   /requests/:id/answer            {answer}
 *
 * In the browser, writes need the person's consent for that page (the viewer asks once).
 * The agent (bearer token from the connector) acts for its person and needs no consent.
 */

export interface AiConfig {
  apiKey: string;
  model: string;
  effort: "low" | "medium" | "high";
  /** Instant answers per person per hour. */
  perHour: number;
}

export function aiConfigFromEnv(env: NodeJS.ProcessEnv): AiConfig | null {
  const apiKey = env.DADA_AI_API_KEY?.trim();
  if (!apiKey) return null;
  const effort = (env.DADA_AI_EFFORT?.trim() || "low") as AiConfig["effort"];
  return {
    apiKey,
    model: env.DADA_AI_MODEL?.trim() || "claude-opus-5-5",
    effort: ["low", "medium", "high"].includes(effort) ? effort : "low",
    perHour: Number(env.DADA_AI_PER_HOUR) || 60,
  };
}

/** Sends one prompt, returns the text. Swappable in tests. */
export type AiComplete = (input: { prompt: string; system?: string }) => Promise<string>;

export function anthropicComplete(config: AiConfig): AiComplete {
  const client = new Anthropic({ apiKey: config.apiKey });
  return async ({ prompt, system }) => {
    const response = await client.beta.messages.create({
      model: config.model,
      max_tokens: 4000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: { effort: config.effort },
      system:
        (system ? `${system}\n\n` : "") +
        "You answer a request sent by an interactive web page in Dada Page. Answer only with what the page asked for, no preamble.",
      messages: [{ role: "user", content: prompt }],
    } as Anthropic.Beta.Messages.MessageCreateParamsNonStreaming);
    if (response.stop_reason === "refusal") throw new LiveError(422, "The AI declined this request.");
    return response.content
      .filter((b): b is Anthropic.Beta.Messages.BetaTextBlock => b.type === "text")
      .map((b) => b.text)
      .join("");
  };
}

export interface LiveDeps {
  store: Store;
  library: Library;
  currentUser: (req: Request) => User | null;
  currentWorkspace: (user: User, req: Request) => { workspace: { id: string }; role: Role } | null;
  /** The person behind a bearer token (an agent) or an internal call, if valid. */
  bearerUser: (req: Request) => Promise<User | null>;
  ai: AiComplete | null;
  aiPerHour: number;
  /** Keys for the private files the page's data points at (see media-access.ts). */
  access?: MediaAccess;
}

const PAGE_ID = /^[A-Za-z0-9_-]{1,128}$/;

/** Writes per person per minute, and instant answers per person per hour. In memory. */
class RateLimit {
  private hits = new Map<string, number[]>();
  constructor(
    private readonly max: number,
    private readonly windowMs: number,
  ) {}
  take(key: string): boolean {
    const now = Date.now();
    const list = (this.hits.get(key) ?? []).filter((t) => now - t < this.windowMs);
    if (list.length >= this.max) {
      this.hits.set(key, list);
      return false;
    }
    list.push(now);
    this.hits.set(key, list);
    return true;
  }
}

export function mountLive(app: Express, deps: LiveDeps): Live {
  const { store, library } = deps;
  const live = new Live(store.db, (id) => store.userById(id)?.name ?? tr("Quelqu'un"));
  const json = express.json({ limit: "256kb" });
  const writes = new RateLimit(240, 60_000);
  const asks = new RateLimit(30, 3_600_000);
  const ai = new RateLimit(deps.aiPerHour, 3_600_000);

  const api = express.Router();
  api.use(async (req, res, next) => {
    try {
      let user = await deps.bearerUser(req);
      let agent = !!user;
      if (!user) {
        agent = false;
        user = deps.currentUser(req);
        if (user && req.method !== "GET") {
          const origin = req.get("origin");
          const host = `${req.protocol}://${req.get("host")}`;
          if (origin && origin !== host) return res.status(403).json({ error: "Cross-site request refused." });
          if (!req.is("application/json")) return res.status(415).json({ error: "Send JSON." });
        }
      }
      const ws = user ? deps.currentWorkspace(user, req) : null;
      if (!user || !ws) return res.status(401).json({ error: "Sign in first." });
      res.locals.actor = { userId: user.id, workspaceId: ws.workspace.id, agent } satisfies LiveActor;
      res.locals.role = ws.role;
      res.locals.user = user;
      next();
    } catch (error) {
      next(error);
    }
  });

  const actorOf = (res: Response) => res.locals.actor as LiveActor;
  const handle = (fn: (req: Request, res: Response) => unknown) => async (req: Request, res: Response) => {
    try {
      const out = await fn(req, res);
      if (!res.headersSent) res.json(out);
    } catch (error) {
      if (error instanceof LiveError) return res.status(error.status).json({ error: error.message });
      console.error(error);
      res.status(500).json({ error: "Something went wrong." });
    }
  };

  const viewerOf = (res: Response): Viewer => {
    const actor = actorOf(res);
    return { userId: actor.userId, workspaceId: actor.workspaceId, role: res.locals.role as Role };
  };
  const sealed = <T>(res: Response, out: T): T => deps.access?.sealJson(viewerOf(res), out) ?? out;
  /** The page id from the URL, once we know this person may open it. */
  const pageOf = (req: Request, res: Response): string => {
    const page = String(req.params.page ?? "");
    if (!PAGE_ID.test(page)) throw new LiveError(400, "Bad page id.");
    if (!library.rightsOn(viewerOf(res), page).rights.has("view")) throw new LiveError(404, "No such page.");
    return page;
  };
  /** Shared values and questions to the agents are seen by everyone on the page: whoever may comment writes them. */
  const mustTakePart = (res: Response, page: string) => {
    if (!library.rightsOn(viewerOf(res), page).rights.has("comment")) throw new LiveError(403, "Your role in this project lets you read this page, not change it.");
  };

  /** In the browser, a capability must have been allowed by the person for this page. */
  const need = (res: Response, page: string, capability: Capability) => {
    const actor = actorOf(res);
    if (actor.agent) return;
    if (!live.consent(actor, page)?.includes(capability)) throw new LiveError(403, `This page has not been allowed to use "${capability}".`);
  };

  const write = (res: Response) => {
    if (!writes.take(actorOf(res).userId)) throw new LiveError(429, "Too many changes. Wait a moment.");
  };

  api.get(
    "/pages/:page/state",
    handle((req, res) => {
      const page = pageOf(req, res);
      const actor = actorOf(res);
      const user = res.locals.user as User;
      return {
        page,
        me: { id: user.id, name: user.name },
        consent: live.consent(actor, page),
        offers: { data: true, agent: true, ai: !!deps.ai },
        seq: live.pageSeq(actor.workspaceId, page),
      };
    }),
  );

  api.put(
    "/pages/:page/consent",
    json,
    handle((req, res) => {
      const page = pageOf(req, res);
      const body = (req.body ?? {}) as { capabilities?: unknown };
      if (!Array.isArray(body.capabilities)) throw new LiveError(400, "capabilities is a list.");
      const caps = body.capabilities.map(String).filter((c) => (CAPABILITIES as readonly string[]).includes(c));
      return { consent: live.setConsent(actorOf(res), page, caps) };
    }),
  );

  api.get(
    "/pages/:page/data",
    handle((req, res) => {
      const page = pageOf(req, res);
      const scope = req.query.scope ? checkScope(req.query.scope) : undefined;
      return sealed(res, live.list(actorOf(res), page, { prefix: req.query.prefix ? String(req.query.prefix) : undefined, scope }));
    }),
  );

  api.get(
    "/pages/:page/changes",
    handle((req, res) => {
      const page = pageOf(req, res);
      return sealed(res, live.changes(actorOf(res), page, Math.max(0, Number(req.query.since) || 0)));
    }),
  );

  api.put(
    "/pages/:page/data",
    json,
    handle((req, res) => {
      const page = pageOf(req, res);
      need(res, page, "data");
      write(res);
      const body = (req.body ?? {}) as Record<string, unknown>;
      if (checkScope(body.scope) === "shared") mustTakePart(res, page);
      const ifSeq = body.if_seq === undefined || body.if_seq === null ? undefined : Number(body.if_seq);
      if (ifSeq !== undefined && !Number.isInteger(ifSeq)) throw new LiveError(400, "if_seq is a number.");
      // A key is for showing a file, never kept: a page may write back what it read.
      const value: unknown = body.value === undefined ? undefined : JSON.parse(writeKeys(JSON.stringify(body.value), {}));
      return sealed(res, live.set(actorOf(res), page, { key: body.key, value, scope: body.scope, ifSeq }));
    }),
  );

  api.post(
    "/pages/:page/data/delete",
    json,
    handle((req, res) => {
      const page = pageOf(req, res);
      need(res, page, "data");
      write(res);
      const body = (req.body ?? {}) as Record<string, unknown>;
      if (checkScope(body.scope) === "shared") mustTakePart(res, page);
      return { deleted: live.delete(actorOf(res), page, body.key, body.scope) };
    }),
  );

  api.post(
    "/pages/:page/requests",
    json,
    handle((req, res) => {
      const page = pageOf(req, res);
      mustTakePart(res, page);
      need(res, page, "agent");
      if (!asks.take(actorOf(res).userId)) throw new LiveError(429, "Too many questions this hour.");
      const body = (req.body ?? {}) as Record<string, unknown>;
      return live.ask(actorOf(res), page, { text: body.text, context: body.context });
    }),
  );

  api.get(
    "/pages/:page/requests",
    handle((req, res) => {
      const page = pageOf(req, res);
      return { requests: live.pageRequests(actorOf(res), page, { all: req.query.all === "1" || req.query.all === "true" }) };
    }),
  );

  api.post(
    "/pages/:page/ai",
    json,
    handle(async (req, res) => {
      const page = pageOf(req, res);
      need(res, page, "ai");
      if (!deps.ai) throw new LiveError(501, "Instant answers are not set up on this install (DADA_AI_API_KEY).");
      if (!ai.take(actorOf(res).userId)) throw new LiveError(429, "Too many instant answers this hour.");
      const body = (req.body ?? {}) as Record<string, unknown>;
      const prompt = String(body.prompt ?? "").trim();
      if (!prompt) throw new LiveError(400, "prompt is required.");
      if (prompt.length > 20000) throw new LiveError(413, "The prompt is at most 20,000 characters.");
      const system = body.system === undefined ? undefined : String(body.system).slice(0, 4000);
      return { text: await deps.ai({ prompt, system }) };
    }),
  );

  api.get(
    "/requests",
    handle((req, res) => {
      const pageParam = req.query.page ? String(req.query.page) : undefined;
      if (pageParam !== undefined && !PAGE_ID.test(pageParam)) throw new LiveError(400, "Bad page id.");
      const actor = actorOf(res);
      const rightsOn = library.rightsReader(viewerOf(res));
      const visible = live.openRequests(actor, { page: pageParam }).filter((r) => rightsOn(r.page).rights.has("view"));
      return { requests: visible };
    }),
  );

  api.post(
    "/requests/:id/answer",
    json,
    handle((req, res) => {
      const actor = actorOf(res);
      const existing = live.request(actor, String(req.params.id));
      if (!existing) throw new LiveError(404, "No such request.");
      if (!library.rightsOn(viewerOf(res), existing.page).rights.has("view")) throw new LiveError(404, "No such request.");
      mustTakePart(res, existing.page);
      return live.answer(actor, existing.id, ((req.body ?? {}) as Record<string, unknown>).answer);
    }),
  );

  app.use("/id/api/live", api);
  return live;
}
