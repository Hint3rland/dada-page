import { createHash, randomBytes } from "node:crypto";
import express, { type Request, type Response } from "express";
import { jwtVerify, SignJWT } from "jose";
import type { Config } from "./config.ts";
import type { Store, User } from "./db.ts";
import { logoSvg } from "./views.ts";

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
}

/** Routes of an organisation's own install, when it belongs to a hub. */
export function hubCellRoutes(
  deps: {
    config: Config;
    store: Store;
    currentUser: (req: Request) => User | null;
    finish: (req: Request, res: Response, email: string, next: string, name?: string, viaHub?: boolean) => Promise<void>;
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
    const all = { name: "Toutes les organisations", url: `${hub.url}/id/orgs` };
    try {
      const r = await fetcher(`${hub.url}/id/cells/orgs?email_hash=${emailHash(user.email)}`, {
        headers: { authorization: `Bearer ${hub.cellToken}` },
        signal: AbortSignal.timeout(5000),
      });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const { orgs } = (await r.json()) as { orgs: OrgLink[] };
      res.json({ orgs, all });
    } catch {
      // The hub cannot be reached: at least this organisation, and the way to the others.
      res.json({ orgs: [{ name: deps.store.firstWorkspace()?.name ?? "", url: deps.config.publicUrl, current: true }], all });
    }
  });

  // What the organisation pays for, for « Réglages > Abonnement ». Owners and admins only.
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
    try {
      const r = await fetcher(`${hub.url}/id/cells/plan`, {
        headers: { authorization: `Bearer ${hub.cellToken}` },
        signal: AbortSignal.timeout(8000),
      });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      res.json({ ...((await r.json()) as object), owner: role === "owner" });
    } catch {
      res.status(502).json({ error: "hub unreachable", manage_url: `${hub.url}/id/orgs/cell/${encodeURIComponent(hub.cellId)}/plan` });
    }
  });

  return router;
}

export const hubButton = (next: string) =>
  `<a class="btn" href="/id/hub/start?next=${encodeURIComponent(next)}">${logoSvg("width:18px;height:18px;margin-right:8px")}Continuer avec Dada Page</a>`;
