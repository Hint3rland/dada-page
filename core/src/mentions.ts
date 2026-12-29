import express, { type Request, type Response, type Router } from "express";
import type { Store } from "./db.ts";
import type { Library, Viewer } from "./library.ts";
import { mentionMail, type Mailer } from "./mail.ts";
import type { Notifier } from "./inbox-routes.ts";
import { tr } from "./lang/index.ts";

/**
 * @mentions in comments.
 *
 *   GET  /id/api/mentions/people?q=   who can be mentioned: the team's active members, and the agents
 *                                      (a guest: the people of their projects, by name only)
 *   POST /id/api/mentions             {url, page_title?, excerpt, people: [user ids or e-mails], page_id?, thread_id?}
 *                                      a line in the inbox of each mentioned member and agent (by name, @Claude, @Agent),
 *                                      and an e-mail to each mentioned member of the same team (not the author)
 *
 * An agent is mentioned by writing @Claude, @ChatGPT, @Agent or @IA in the comment. Nothing is sent for it:
 * the connector finds those comments and gives them to the agent (its check_inbox tool).
 */

export const AGENTS = [
  { handle: "claude", name: "Claude", kind: "agent" as const },
  { handle: "chatgpt", name: "ChatGPT", kind: "agent" as const },
  { handle: "agent", name: "Agent", kind: "agent" as const },
];

export interface MentionDeps {
  store: Store;
  library: Library;
  mailer: Mailer | null;
  product: string;
  publicUrl: string;
  /** Writes the inbox lines (people and agents). */
  notifier?: Notifier;
  /** Most mention e-mails one person may trigger per hour. Default 60. */
  maxPerHour?: number;
}

const fold = (s: string) => s.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();

export function mentionsRouter(deps: MentionDeps): Router {
  const router = express.Router();
  const sentBy = new Map<string, number[]>();
  const viewerOf = (res: Response) => res.locals.viewer as Viewer;

  router.get("/people", (req: Request, res: Response) => {
    const viewer = viewerOf(res);
    const q = fold(String(req.query.q ?? "").trim().replace(/^@/, ""));
    const match = (...fields: string[]) => !q || fields.some((f) => fold(f).includes(q));
    const known = deps.library.companions(viewer);
    const mail = (m: { id: string; email: string }) => (known && m.id !== viewer.userId ? "" : m.email);
    const people = deps.store
      .members(viewer.workspaceId)
      .filter((m) => m.status === "active" && (!known || known.has(m.id)) && match(m.name || m.email.split("@")[0]!, mail(m)))
      .map((m) => ({ id: m.id, name: m.name || m.email.split("@")[0], email: mail(m), kind: "person" as const, me: m.id === viewer.userId }));
    // Invited to one page only: not one of the members, but they have a name here.
    const self = deps.store.membership(viewer.workspaceId, viewer.userId) ? null : deps.store.userById(viewer.userId);
    if (self && match(self.name)) people.push({ id: self.id, name: self.name, email: self.email, kind: "person", me: true });
    res.json({ people, agents: self ? [] : AGENTS.filter((a) => match(a.handle, a.name)) });
  });

  router.post("/", express.json({ limit: "32kb" }), async (req: Request, res: Response) => {
    const viewer = viewerOf(res);
    const body = (req.body ?? {}) as Record<string, unknown>;
    let link: URL;
    try {
      link = new URL(String(body.url ?? ""));
    } catch {
      return res.status(400).json({ error: "Send the comment's url." });
    }
    if (link.origin !== new URL(deps.publicUrl).origin) return res.status(400).json({ error: "The url must be on this site." });
    const excerpt = String(body.excerpt ?? "").trim().slice(0, 500);
    if (!excerpt) return res.status(400).json({ error: "Send the comment's text as excerpt." });
    const pageTitle = String(body.page_title ?? "").trim().slice(0, 200);
    const wanted = Array.isArray(body.people) ? body.people.map(String).slice(0, 20) : [];

    if (typeof body.page_id === "string" && !deps.library.rightsOn(viewer, body.page_id).rights.has("view")) return res.status(404).json({ error: "No such page." });
    const known = deps.library.companions(viewer);
    const members = deps.store.members(viewer.workspaceId).filter((m) => m.status === "active" && (!known || known.has(m.id)));
    const author = members.find((m) => m.id === viewer.userId);
    const targets = members.filter((m) => m.id !== viewer.userId && wanted.some((w) => w === m.id || w.toLowerCase() === m.email.toLowerCase()));
    if (!author) return res.json({ notified: 0, mail: false, people: [] }); // invited to one page: they call no one of the team
    const authorName = author?.name || author?.email || tr("Quelqu'un");
    deps.notifier?.mentioned(viewer.workspaceId, { id: viewer.userId, name: authorName, role: "human" }, {
      people: targets.map((t) => t.id),
      excerpt,
      url: link.href,
      page_title: pageTitle,
      ...(typeof body.page_id === "string" ? { page_id: body.page_id } : {}),
      ...(typeof body.thread_id === "string" ? { thread_id: body.thread_id } : {}),
    });
    if (!deps.mailer) return res.json({ notified: 0, mail: false, people: targets.map((t) => t.id) });

    const now = Date.now();
    const recent = (sentBy.get(viewer.userId) ?? []).filter((t) => now - t < 3_600_000);
    if (recent.length + targets.length > (deps.maxPerHour ?? 60)) return res.status(429).json({ error: "Too many mentions this hour." });
    sentBy.set(viewer.userId, [...recent, ...targets.map(() => now)]);

    let notified = 0;
    for (const t of targets) {
      try {
        await deps.mailer.send(mentionMail(deps.product, t.email, authorName, pageTitle, excerpt, link.href));
        notified++;
      } catch (error) {
        console.error(`Mention e-mail to ${t.email} failed:`, error);
      }
    }
    res.json({ notified, mail: true, people: targets.map((t) => t.id) });
  });

  return router;
}
