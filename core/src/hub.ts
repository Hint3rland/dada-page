import { createHash, randomBytes } from "node:crypto";
import express, { type Request, type Response } from "express";
import { jwtVerify, SignJWT } from "jose";
import type { Config } from "./config.ts";
import type { Store, User } from "./db.ts";
import { logoSvg } from "./views.ts";
import { tr } from "./lang/index.ts";

/**
 * Hosted organisations: one sign-in for all of them, and a way to switch.
 *
 * The control plane (the hosted site) is the "hub". An organisation's own install trusts it:
 * "Continuer avec Dada Page" sends the person to the hub, which sends them back with a short ticket
 * (60 s, signed with the organisation's own token, valid only for that organisation). The organisation
 * then signs them in with its usual rules: a person who was not invited still lands on "Pas encore d'accès".
 * Only the e-mail and name travel. Content stays in each organisation.
 *
 * To list "my organisations", each organisation tells the hub who its members are, as SHA-256 of their
 * e-mail (never the e-mails themselves), with its usage counts.
 *
 * DADA_HUB_URL  the hub's address, e.g. https://dadapage.com (with DADA_CELL_ID and DADA_CELL_TOKEN)
 */

export const emailHash = (email: string) => createHash("sha256").update(email.trim().toLowerCase()).digest("hex");

const TICKET_SECONDS = 60;
const STATE_COOKIE = "dada_hub_state";

export interface Ticket {
  email: string;
  name: string;
  next: string;
}

export async function makeTicket(cellToken: string, cellId: string, state: string, user: User, next: string): Promise<string> {
  return new SignJWT({ email: user.email, name: user.name, state, next })
    .setProtectedHeader({ alg: "HS256" })
    .setAudience(cellId)
    .setIssuedAt()
    .setExpirationTime(`${TICKET_SECONDS}s`)
    .sign(new TextEncoder().encode(cellToken));
}

export async function readTicket(cellToken: string, cellId: string, ticket: string, state: string): Promise<Ticket | null> {
  try {
    const { payload } = await jwtVerify(ticket, new TextEncoder().encode(cellToken), { audience: cellId, algorithms: ["HS256"] });
    if (payload.state !== state || typeof payload.email !== "string") return null;
    return { email: payload.email, name: typeof payload.name === "string" ? payload.name : "", next: typeof payload.next === "string" ? payload.next : "/" };
  } catch {
    return null;
  }
}

/**
 * One connection for all of a person's organisations (the front door, mcp.dadapage.com).
 * The person signs in once on the hub and picks their organisations there. For each one, the hub signs a
 * short ticket (2 min, one use, signed with that organisation's own token, like the sign-in ticket) that
 * names the person and the agent. The door gives it to the organisation, which makes a permanent key for
 * that person's agent, under its own rules: only a member gets one, and the agent shows in Réglages > Agents,
 * where it can be cut like any other.
 */
const AGENT_TICKET_SECONDS = 120;

export interface AgentTicket {
  email: string;
  name: string;
  /** The agent's app name, e.g. "Claude". */
  agent: string;
  /** The agent's sign-in at the door: one agent per person and door client. */
  client: string;
  jti: string;
}

export async function makeAgentTicket(cellToken: string, cellId: string, t: Omit<AgentTicket, "jti">): Promise<string> {
  return new SignJWT({ purpose: "agent", email: t.email, name: t.name, agent: t.agent, client: t.client })
    .setProtectedHeader({ alg: "HS256" })
    .setAudience(cellId)
    .setJti(randomBytes(12).toString("base64url"))
    .setIssuedAt()
    .setExpirationTime(`${AGENT_TICKET_SECONDS}s`)
    .sign(new TextEncoder().encode(cellToken));
}

export async function readAgentTicket(cellToken: string, cellId: string, ticket: string): Promise<AgentTicket | null> {
  try {
    const { payload: p } = await jwtVerify(ticket, new TextEncoder().encode(cellToken), { audience: cellId, algorithms: ["HS256"], maxTokenAge: `${AGENT_TICKET_SECONDS}s` });
    if (p.purpose !== "agent" || typeof p.email !== "string" || typeof p.client !== "string" || typeof p.jti !== "string") return null;
    const agent = typeof p.agent === "string" && p.agent.trim() ? p.agent.trim().slice(0, 60) : tr("Agent");
    return { email: p.email, name: typeof p.name === "string" ? p.name : "", agent, client: p.client.slice(0, 120), jti: p.jti };
  } catch {
    return null;
  }
}

/**
 * Sending a project to another organisation (transfer.ts). The sending organisation asks the hub, which checks
 * that the person belongs to both and signs a ticket for the receiving one (with that organisation's token).
 * The ticket says where to fetch the project (the sender's address, as the hub knows it, never as the sender
 * says it) and the short secret that opens it. The hub never sees the content.
 */
const TRANSFER_TICKET_SECONDS = 15 * 60;

export interface TransferTicket {
  email: string;
  from: { name: string; url: string };
  transfer_id: string;
  token: string;
  name: string;
  mode: "copy" | "move";
  count: number;
  /** The agent that asked, if any (its name). */
  agent: string | null;
}

export async function makeTransferTicket(cellToken: string, cellId: string, t: TransferTicket): Promise<string> {
  return new SignJWT({ purpose: "transfer", ...t })
    .setProtectedHeader({ alg: "HS256" })
    .setAudience(cellId)
    .setIssuedAt()
    .setExpirationTime(`${TRANSFER_TICKET_SECONDS}s`)
    .sign(new TextEncoder().encode(cellToken));
}

export async function readTransferTicket(cellToken: string, cellId: string, ticket: string): Promise<TransferTicket | null> {
  try {
    const { payload: p } = await jwtVerify(ticket, new TextEncoder().encode(cellToken), { audience: cellId, algorithms: ["HS256"], maxTokenAge: `${TRANSFER_TICKET_SECONDS}s` });
    const from = p.from as { name?: unknown; url?: unknown } | undefined;
    if (p.purpose !== "transfer" || typeof p.email !== "string" || typeof p.transfer_id !== "string" || typeof p.token !== "string") return null;
    if (!from || typeof from.url !== "string" || !/^https?:\/\//.test(from.url)) return null;
    return {
      email: p.email,
      from: { name: typeof from.name === "string" ? from.name : "", url: from.url.replace(/\/+$/, "") },
      transfer_id: p.transfer_id,
      token: p.token,
      name: typeof p.name === "string" ? p.name : tr("Projet"),
      mode: p.mode === "move" ? "move" : "copy",
      count: typeof p.count === "number" ? p.count : 0,
      agent: typeof p.agent === "string" ? p.agent : null,
    };
  } catch {
    return null;
  }
}

export interface HubSide {
  url: string;
  cellId: string;
  cellToken: string;
  /** A self-host its owner linked (hub-link.ts): no subscription, sharing only if turned on. */
  linked?: boolean;
}

export function hubFromEnv(env: NodeJS.ProcessEnv = process.env): HubSide | null {
  const url = env.DADA_HUB_URL?.trim().replace(/\/+$/, "");
  const cellId = env.DADA_CELL_ID?.trim();
  const cellToken = env.DADA_CELL_TOKEN?.trim();
  return url && cellId && cellToken ? { url, cellId, cellToken } : null;
}

export interface OrgLink {
  name: string;
  url: string;
  current: boolean;
  /** The organisation's id on the hub: where to send a project (transfer.ts). */
  cell?: string;
}

/** Routes of an organisation's own install, when it belongs to a hub. */
export function hubCellRoutes(
  deps: {
    config: Config;
    store: Store;
    currentUser: (req: Request) => User | null;
    finish: (req: Request, res: Response, email: string, next: string, name?: string, viaHub?: boolean) => Promise<void>;
    /** Room used by the organisation's files, and its limit (storage-quota.ts). */
    storage?: () => { used: number; limit: number | null };
    /** How many guests the team has: free, shown next to the people it pays for. */
    guests?: (workspaceId: string) => number;
    fetch?: typeof fetch;
  },
  hubSide: HubSide | (() => HubSide | null),
): express.Router {
  const router = express.Router();
  // A self-host can be linked or unlinked while it runs: the hub is read on each request.
  const current = typeof hubSide === "function" ? hubSide : () => hubSide;
  const secure = deps.config.publicUrl.startsWith("https://");
  const fetcher = deps.fetch ?? fetch;
  const safeNext = (v: unknown) => (typeof v === "string" && v.startsWith("/") && !v.startsWith("//") ? v : "/");

  router.get("/id/hub/start", (req, res) => {
    const hub = current();
    if (!hub) return res.redirect("/id/login");
    const state = randomBytes(18).toString("base64url");
    res.cookie(STATE_COOKIE, state, { httpOnly: true, secure, sameSite: "lax", path: "/id/hub", maxAge: 10 * 60_000 });
    const q = new URLSearchParams({ cell: hub.cellId, state, next: safeNext(req.query.next) });
    res.redirect(`${hub.url}/id/hub/sso?${q}`);
  });

  router.get("/id/hub/callback", async (req, res) => {
    const hub = current();
    if (!hub) return res.redirect("/id/login");
    const state = (req.headers.cookie ?? "").split(";").map((s) => s.trim()).find((s) => s.startsWith(`${STATE_COOKIE}=`))?.slice(STATE_COOKIE.length + 1);
    res.clearCookie(STATE_COOKIE, { path: "/id/hub" });
    const ticket = state ? await readTicket(hub.cellToken, hub.cellId, String(req.query.ticket ?? ""), decodeURIComponent(state)) : null;
    if (!ticket) return res.redirect("/id/login?hub=failed");
    await deps.finish(req, res, ticket.email, safeNext(ticket.next), ticket.name, true);
  });

  // The person's other organisations, for the switcher at the top of the menu.
  router.get("/id/api/orgs", async (req, res) => {
    const hub = current();
    if (!hub) return res.status(404).json({ error: "not linked" });
    const user = deps.currentUser(req);
    if (!user) return res.status(401).json({ error: "sign in" });
    const all = { name: tr("Toutes les organisations"), url: `${hub.url}/id/orgs` };
    const here: OrgLink = { name: deps.store.firstWorkspace()?.name ?? "", url: deps.config.publicUrl, current: true };
    try {
      const r = await fetcher(`${hub.url}/id/cells/orgs?email_hash=${emailHash(user.email)}`, {
        headers: { authorization: `Bearer ${hub.cellToken}` },
        signal: AbortSignal.timeout(5000),
      });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const { orgs } = (await r.json()) as { orgs: OrgLink[] };
      // Someone who just joined: the hub may not know it yet. They are here, so this organisation is in the list.
      res.json({ orgs: orgs.some((o) => o.current) ? orgs : [here, ...orgs], all });
    } catch {
      // The hub cannot be reached: at least this organisation, and the way to the others.
      res.json({ orgs: [here], all });
    }
  });

  // What the organisation pays for, for « Réglages > Abonnement » and the bottom of the menu. Owners and admins only.
  // The menu asks at each load: a plan in order is kept 5 minutes. A plan with something to settle is asked again
  // each time, so the banner leaves as soon as it is paid. Réglages asks with ?fresh=1.
  let planKept: { at: number; plan: Record<string, unknown> } | null = null;
  router.get("/id/api/plan", async (req, res) => {
    const hub = current();
    if (!hub) return res.status(404).json({ error: "not linked" });
    const user = deps.currentUser(req);
    if (!user) return res.status(401).json({ error: "sign in" });
    const ws = deps.store.firstWorkspace();
    const role = ws ? deps.store.membership(ws.id, user.id)?.role : undefined;
    if (role !== "owner" && role !== "admin") return res.status(403).json({ error: "owners only" });
    // A linked self-host pays nothing on the hub.
    if (hub.linked) return res.status(404).json({ error: "no subscription" });
    const answer = (plan: Record<string, unknown>) => res.set("cache-control", "no-store").json({ ...plan, owner: role === "owner", guests: deps.guests?.(ws!.id) ?? 0, storage: deps.storage?.() ?? null });
    if (planKept && req.query.fresh === undefined && Date.now() - planKept.at < 5 * 60_000) return answer(planKept.plan);
    try {
      const r = await fetcher(`${hub.url}/id/cells/plan`, {
        headers: { authorization: `Bearer ${hub.cellToken}` },
        signal: AbortSignal.timeout(8000),
      });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const plan = (await r.json()) as Record<string, unknown>;
      planKept = plan.paid === true && plan.status !== "past_due" ? { at: Date.now(), plan } : null;
      answer(plan);
    } catch {
      res.status(502).json({ error: "hub unreachable", manage_url: `${hub.url}/id/orgs/cell/${encodeURIComponent(hub.cellId)}/plan` });
    }
  });

  // The front door brings a ticket from the hub: the person's agent gets a permanent key for this organisation.
  const usedTickets = new Map<string, number>();
  router.post("/id/hub/agent-key", express.json({ limit: "8kb" }), async (req, res) => {
    const hub = current();
    if (!hub) return res.status(404).json({ error: "not linked" });
    const ticket = await readAgentTicket(hub.cellToken, hub.cellId, String(req.body?.ticket ?? ""));
    if (!ticket) return res.status(401).json({ error: "invalid_ticket" });
    const now = Date.now();
    for (const [jti, until] of usedTickets) if (until < now) usedTickets.delete(jti);
    if (usedTickets.has(ticket.jti)) return res.status(401).json({ error: "invalid_ticket" });
    usedTickets.set(ticket.jti, now + 2 * AGENT_TICKET_SECONDS * 1000);
    const ws = deps.store.firstWorkspace();
    const user = deps.store.userByEmail(ticket.email);
    const member = ws && user ? deps.store.membership(ws.id, user.id) : null;
    // Only someone already in this organisation, and not turned off: the organisation's own rules.
    if (!ws || !user || !member || member.status !== "active") return res.status(403).json({ error: "no_access" });
    const agent = deps.store.ensureAgent(ws.id, user.id, `door:${ticket.client}`, ticket.agent);
    const made = deps.store.createAgentKey(agent);
    res.set("cache-control", "no-store").json({
      key: made.key,
      key_id: made.id,
      agent: { id: agent.id, name: agent.name },
      org: { name: ws.name },
      role: member.role,
    });
  });

  return router;
}

export const hubButton = (next: string) =>
  tr`<a class="btn" href="/id/hub/start?next=${encodeURIComponent(next)}">${logoSvg("width:18px;height:18px;margin-right:8px")}Continuer avec Dada Page</a>`;
