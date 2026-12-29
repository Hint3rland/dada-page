import { createHash, randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { Request } from "express";

/**
 * Who opened a page, from outside the team: guests, and whoever has a link.
 *
 * Kept for 12 months, one line per opening: the page, when, the address when the person proved it (else only how
 * they came in), and the version of a Web page or a Deck. Never the IP address, the device, the time spent or what
 * they did there. The team's own visits and the agents' are never written down.
 * The same person on the same page counts once per half hour.
 *
 * Someone who refuses is no longer counted, and their past openings are erased. Only a print of their address stays,
 * to keep to it, and the team reads "Ouvertures non enregistrées".
 */
export type Via = "account" | "email" | "password" | "public";

export interface Opening {
  ref: string;
  /** The address, once proven. Null for someone who came with a password or a public link. */
  who: string | null;
  via: Via;
  version: number | null;
  at: string;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS page_views (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  workspace_id TEXT NOT NULL,
  ref TEXT NOT NULL,
  who TEXT,
  via TEXT NOT NULL,
  version INTEGER,
  at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS page_views_page ON page_views(workspace_id, ref, at);
CREATE INDEX IF NOT EXISTS page_views_at ON page_views(at);
CREATE TABLE IF NOT EXISTS page_view_refusals (
  who_hash TEXT PRIMARY KEY,
  at TEXT NOT NULL
);
`;
const DAY = 86_400_000;
export const KEPT_DAYS = 365;
/** The same person coming back sooner is still the same opening. */
export const AGAIN_MS = 30 * 60_000;
/** Set in the browser of someone who refuses, at their request. The library reads it too (web patch 0149). */
export const NO_VIEWS_COOKIE = "dada_no_views";

const plain = (email: string) => email.trim().toLowerCase();
const hashOf = (email: string) => createHash("sha256").update(`dada page views\n${plain(email)}`).digest("hex");

export class PageViews {
  /** Who came lately, in memory only: "team page person" to the last time they were there. */
  private readonly lately = new Map<string, number>();
  private readonly salt = randomBytes(16);
  /** When this Dada Page began to count. */
  private readonly began: string;

  constructor(private readonly db: DatabaseSync) {
    db.exec(SCHEMA);
    db.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES ('page_views.began', ?)").run(new Date().toISOString());
    this.began = (db.prepare("SELECT value FROM settings WHERE key = 'page_views.began'").get() as { value: string }).value;
    this.purge();
    setInterval(() => this.purge(), DAY).unref();
  }

  purge(now = Date.now()): void {
    this.db.prepare("DELETE FROM page_views WHERE at < ?").run(new Date(now - KEPT_DAYS * DAY).toISOString());
  }

  /** Openings are known from this moment on: before it, nobody can say that a page was not opened. */
  since(now = Date.now()): string {
    const kept = new Date(now - KEPT_DAYS * DAY).toISOString();
    return this.began > kept ? this.began : kept;
  }

  /** Tells two visitors without a name apart for half an hour. It never leaves the memory, and nobody can be found from it. */
  visitor(...parts: (string | undefined)[]): string {
    return createHash("sha256").update(this.salt).update(parts.join("\n")).digest("hex");
  }

  private keyOf = (workspaceId: string, ref: string, person: string) => `${workspaceId} ${ref} ${person}`;

  /** One opening. False when it is not kept: the person refused, or was there a moment ago. */
  record(o: { workspaceId: string; ref: string; who: string | null; via: Via; version?: number | null; visitor?: string }, now = Date.now()): boolean {
    const who = o.who === null ? null : plain(o.who);
    if (who !== null && this.refused(who)) return false;
    const key = this.keyOf(o.workspaceId, o.ref, who ?? o.visitor ?? "");
    const before = who === null ? undefined : (this.db.prepare("SELECT MAX(at) AS at FROM page_views WHERE workspace_id = ? AND ref = ? AND who = ?").get(o.workspaceId, o.ref, who) as { at: string | null }).at;
    const last = Math.max(this.lately.get(key) ?? 0, before ? Date.parse(before) : 0);
    this.seen(key, now);
    if (now - last < AGAIN_MS) return false;
    this.db
      .prepare("INSERT INTO page_views (workspace_id, ref, who, via, version, at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(o.workspaceId, o.ref, who, o.via, o.version ?? null, new Date(now).toISOString());
    return true;
  }

  /** Someone is still there, or just left: coming back within half an hour is the same opening. */
  stayed(workspaceId: string, ref: string, who: string, now = Date.now()): void {
    this.seen(this.keyOf(workspaceId, ref, plain(who)), now);
  }

  private seen(key: string, now: number): void {
    this.lately.set(key, now);
    if (this.lately.size > 5000) for (const [k, at] of this.lately) if (now - at > AGAIN_MS) this.lately.delete(k);
  }

  /** The openings of these pages, newest first. */
  of(workspaceId: string, refs: readonly string[], since = 0): Opening[] {
    if (!refs.length) return [];
    return this.db
      .prepare("SELECT ref, who, via, version, at FROM page_views WHERE workspace_id = ? AND ref IN (SELECT value FROM json_each(?)) AND at >= ? ORDER BY at DESC, id DESC")
      .all(workspaceId, JSON.stringify(refs), new Date(since).toISOString()) as unknown as Opening[];
  }

  refused(email: string): boolean {
    return this.db.prepare("SELECT 1 FROM page_view_refusals WHERE who_hash = ?").get(hashOf(email)) !== undefined;
  }
  refuse(email: string): void {
    this.db.prepare("INSERT OR IGNORE INTO page_view_refusals (who_hash, at) VALUES (?, ?)").run(hashOf(email), new Date().toISOString());
    this.db.prepare("DELETE FROM page_views WHERE who = ?").run(plain(email));
    for (const key of this.lately.keys()) if (key.endsWith(` ${plain(email)}`)) this.lately.delete(key);
  }
  accept(email: string): void {
    this.db.prepare("DELETE FROM page_view_refusals WHERE who_hash = ?").run(hashOf(email));
  }
}

const ROBOTS = /(?<!cu)bot\b|crawl|spider|preview|facebookexternalhit|embedly|iframely|headless/i;

/**
 * A person opening the page in a tab, as far as the request tells: not a robot, not the card a messaging app draws for
 * a link, not a page loaded ahead or inside another one.
 */
export function isVisit(req: Pick<Request, "method" | "get">): boolean {
  const ua = req.get("user-agent") ?? "";
  const said = (name: string, wanted: string) => (req.get(name) ?? wanted) === wanted;
  return req.method === "GET" && ua.startsWith("Mozilla/") && !ROBOTS.test(ua) && !/prefetch|prerender|preview/i.test(`${req.get("sec-purpose") ?? ""} ${req.get("purpose") ?? ""}`) && said("sec-fetch-mode", "navigate") && said("sec-fetch-dest", "document");
}

/** This browser asked not to be counted. */
export const refusesViews = (req: Pick<Request, "headers">): boolean => new RegExp(`(?:^|;\\s*)${NO_VIEWS_COOKIE}=1(?:;|$)`).test(req.headers.cookie ?? "");
