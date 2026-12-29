/**
 * Who is on a page right now, and where (owner, 21 Dec 2026): « moi et Guillaume, voir les 2 humains
 * dessus et voir leur curseur bouger, ainsi que ceux des agents ».
 *
 * One live room per page (a Web page, a Deck, a Canvas, a Sheet). Each person who has the page open
 * is in it, with a colour and, when they move, a cursor. Agents join it while they work on the page,
 * with the place they change when there is one (a slide, a cell). The Doc has its own (Yjs).
 *
 *   POST /id/api/here               {ref, kind, cursor}   where I am (a person or an agent)
 *   GET  /id/api/here/stream?ref=   a live stream (text/event-stream): "here" with everyone, mine marked (v=: the version on screen)
 *   GET  /id/api/here?ref=          the same list, once
 *   GET  /id/here.js                the script each brick loads to draw avatars and cursors
 *
 * Everything is in memory: it only matters while people are there. A cursor is opaque to core: each
 * brick says what it means (an element and a spot in it on a Web page, a slide on a Deck, a point on
 * a Canvas, a cell on a Sheet), so the same spot shows on screens of any size.
 */
import express, { type Express, type Request, type Response } from "express";
import type { Library } from "./library.ts";
import { agentFaceUrl } from "./viewer.ts";
import type { Actor } from "./work-routes.ts";
import { SCRIPT_CACHE, tr, trScript } from "./lang/index.ts";

export interface HereMember {
  id: string;
  name: string;
  kind: "person" | "agent";
  color: string;
  /** An agent's own avatar (the robot face it has in Réglages > Agents); null for a person. */
  face: string | null;
  cursor: unknown;
  doing: string | null;
}

interface Member extends HereMember {
  seen: number;
  conns: number;
}

/** Soft, readable colours, one per person (the same on every page). */
const COLORS = ["#2f6fe0", "#0f9d76", "#b4579b", "#d08a12", "#7a5af5", "#c2412d", "#1d8fb0", "#5f7d1f"];
const AGENT_COLOR = "#37352f";
const faceOf = (agentId: string): string | null => (/^agt_[a-f0-9]{16}$/.test(agentId) ? agentFaceUrl(agentId) : null);
const colorOf = (id: string): string => {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return COLORS[h % COLORS.length]!;
};

const MAX_CURSOR = 1500;
const MAX_MEMBERS = 60;

export class Here {
  private readonly rooms = new Map<string, Map<string, Member>>();
  private readonly listeners = new Map<string, Set<(list: HereMember[]) => void>>();
  private readonly pending = new Set<string>();
  /** A person who stopped sending for this long, with no stream open, has left. */
  static readonly PERSON_TTL = 45_000;
  /** An agent is shown this long after its last move. */
  static readonly AGENT_TTL = 120_000;

  private room(key: string): Map<string, Member> {
    let r = this.rooms.get(key);
    if (!r) {
      r = new Map();
      this.rooms.set(key, r);
    }
    return r;
  }

  private upsert(key: string, id: string, init: () => Member): Member | null {
    const r = this.room(key);
    let m = r.get(id);
    if (!m) {
      if (r.size >= MAX_MEMBERS) return null;
      m = init();
      r.set(id, m);
    }
    m.seen = Date.now();
    return m;
  }

  /** A person opens the page (a stream). Returns what to call when the stream closes. */
  join(workspaceId: string, ref: string, who: { id: string; name: string }): () => void {
    const key = `${workspaceId}/${ref}`;
    const m = this.upsert(key, who.id, () => ({ id: who.id, name: who.name, kind: "person", color: colorOf(who.id), face: null, cursor: null, doing: null, seen: 0, conns: 0 }));
    if (!m) return () => {};
    m.conns += 1;
    this.changed(key);
    return () => {
      m.conns -= 1;
      if (m.conns <= 0) {
        this.rooms.get(key)?.delete(who.id);
        this.changed(key);
      }
    };
  }

  /** A person or an agent moves. False when the cursor is too big to keep. */
  move(workspaceId: string, ref: string, who: { id: string; name: string; agent: boolean; face?: string | null }, cursor: unknown, doing?: string | null): boolean {
    const text = cursor === undefined || cursor === null ? "" : JSON.stringify(cursor);
    if (text.length > MAX_CURSOR) return false;
    const key = `${workspaceId}/${ref}`;
    const m = this.upsert(key, who.id, () => ({
      id: who.id,
      name: who.name,
      kind: who.agent ? "agent" : "person",
      color: who.agent ? AGENT_COLOR : colorOf(who.id),
      face: who.face ?? null,
      cursor: null,
      doing: null,
      seen: 0,
      conns: 0,
    }));
    if (!m) return false;
    m.cursor = text ? (JSON.parse(text) as unknown) : null;
    if (doing !== undefined) m.doing = doing;
    this.changed(key);
    return true;
  }

  /** An agent works on the page (it publishes, proposes, writes a cell…). Keeps its last place unless given one. */
  agent(workspaceId: string, ref: string, who: { id: string; name: string }, doing: string, cursor?: unknown): void {
    const key = `${workspaceId}/${ref}`;
    const id = `agent:${who.id}`;
    const m = this.upsert(key, id, () => ({ id, name: who.name, kind: "agent", color: AGENT_COLOR, face: faceOf(who.id), cursor: null, doing: null, seen: 0, conns: 0 }));
    if (!m) return;
    m.doing = doing;
    if (cursor !== undefined) {
      const text = JSON.stringify(cursor ?? null);
      if (text.length <= MAX_CURSOR) m.cursor = cursor ?? null;
    }
    this.changed(key);
  }

  /** The agents' work on this page is over (kept, published or set aside). People stay. */
  agentsDone(workspaceId: string, ref: string): void {
    const key = `${workspaceId}/${ref}`;
    const r = this.rooms.get(key);
    if (!r) return;
    let any = false;
    for (const [id, m] of r) if (m.kind === "agent") { r.delete(id); any = true; }
    if (any) this.changed(key);
  }

  list(workspaceId: string, ref: string): HereMember[] {
    const r = this.rooms.get(`${workspaceId}/${ref}`);
    if (!r) return [];
    const now = Date.now();
    const out: HereMember[] = [];
    for (const [id, m] of r) {
      const ttl = m.kind === "agent" ? Here.AGENT_TTL : Here.PERSON_TTL;
      if (m.conns <= 0 && now - m.seen > ttl) {
        r.delete(id);
        continue;
      }
      out.push({ id: m.id, name: m.name, kind: m.kind, color: m.color, face: m.face, cursor: m.cursor, doing: m.doing });
    }
    if (r.size === 0 && !this.listeners.get(`${workspaceId}/${ref}`)?.size) this.rooms.delete(`${workspaceId}/${ref}`);
    return out;
  }

  subscribe(workspaceId: string, ref: string, fn: (list: HereMember[]) => void): () => void {
    const key = `${workspaceId}/${ref}`;
    let set = this.listeners.get(key);
    if (!set) {
      set = new Set();
      this.listeners.set(key, set);
    }
    set.add(fn);
    return () => {
      set.delete(fn);
      if (set.size === 0) this.listeners.delete(key);
    };
  }

  /** Tell the room, at most every 40 ms (cursors move often). */
  private changed(key: string): void {
    if (this.pending.has(key) || !this.listeners.get(key)?.size) return;
    this.pending.add(key);
    setTimeout(() => {
      this.pending.delete(key);
      const [ws, ...rest] = key.split("/");
      const list = this.list(ws!, rest.join("/"));
      for (const fn of this.listeners.get(key) ?? []) fn(list);
    }, 40).unref?.();
  }
}

/** The name others see: the person's name, never their e-mail address. */
const nameOf = (a: Actor): string => (a.agent ? a.agent.name : a.user.name?.trim() || (a.user.email ?? "").split("@")[0] || tr("Quelqu'un"));
const idOf = (a: Actor): string => (a.agent ? `agent:${a.agent.id}` : a.user.id);
const REF = /^[A-Za-z0-9_-]{1,128}$/;

export interface HereDeps {
  here: Here;
  library: Library;
  actor: (req: Request) => Promise<Actor | null>;
  /** A person has the page on screen (page-views.ts counts the guests). Returns what to call when they leave. */
  arrived?: (req: Request, a: Actor, ref: string, version: number | null) => () => void;
}

export function mountHere(app: Express, deps: HereDeps): void {
  const { here, library } = deps;
  const json = express.json({ limit: "16kb" });

  /** The page must be one this person may open (any kind). Pages not filed anywhere belong to the team, not to guests. */
  const mayOpen = (a: Actor, ref: string): boolean => {
    if (!REF.test(ref)) return false;
    return library.rightsOn({ userId: a.user.id, workspaceId: a.workspaceId, role: a.role }, ref).rights.has("view");
  };

  const withActor =
    (fn: (a: Actor, req: Request, res: Response) => unknown) =>
    async (req: Request, res: Response) => {
      const a = await deps.actor(req);
      if (!a) return res.status(401).json({ error: "Sign in first." });
      const ref = String((req.method === "GET" ? req.query.ref : (req.body as Record<string, unknown> | undefined)?.ref) ?? "");
      if (!mayOpen(a, ref)) return res.status(404).json({ error: "No such page." });
      const out = await fn(a, req, res);
      if (out !== undefined && !res.headersSent) res.json(out);
    };

  app.post("/id/api/here", json, withActor((a, req) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    const ok = here.move(a.workspaceId, String(b.ref), { id: idOf(a), name: nameOf(a), agent: a.agent !== null, face: a.agent ? faceOf(a.agent.id) : null }, b.cursor ?? null, a.agent ? (typeof b.doing === "string" ? b.doing.slice(0, 60) : "reading") : undefined);
    return { ok };
  }));

  app.get("/id/api/here", withActor((a, req) => ({ me: idOf(a), people: here.list(a.workspaceId, String(req.query.ref)) })));

  app.get("/id/api/here/stream", withActor((a, req, res) => {
    const ref = String(req.query.ref);
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive", "x-accel-buffering": "no" });
    res.flushHeaders();
    const me = idOf(a);
    const send = (people: HereMember[]) => res.write(`event: here\ndata: ${JSON.stringify({ me, people })}\n\n`);
    const off = here.subscribe(a.workspaceId, ref, send);
    const leave = a.agent ? () => {} : here.join(a.workspaceId, ref, { id: me, name: nameOf(a) });
    const gone = deps.arrived?.(req, a, ref, Number.parseInt(String(req.query.v ?? ""), 10) || null);
    send(here.list(a.workspaceId, ref));
    const ping = setInterval(() => res.write(": ping\n\n"), 25_000);
    req.on("close", () => {
      clearInterval(ping);
      off();
      leave();
      gone?.();
    });
    return undefined;
  }));

  app.get("/id/here.js", (_req, res) => {
    res.set(SCRIPT_CACHE).type("application/javascript").send(trScript(HERE_SCRIPT));
  });
  app.get("/id/deck-here.js", (_req, res) => {
    res.set(SCRIPT_CACHE).type("application/javascript").send(trScript(DECK_HERE_SCRIPT));
  });
}

/**
 * /id/here.js: avatars and cursors, the same in every brick that core serves (Deck, Canvas, Sheet).
 *
 *   const room = dadaHere.join({
 *     ref, kind,
 *     anchor(x, y)  → the cursor for a point of the window, or null (outside the page),
 *     place(cursor) → {x, y} in the window for someone's cursor, or null when it is not on screen,
 *     box(cursor)   → {x, y, w, h} to outline (a cell, a slide an agent changes), optional,
 *     slot,         → where the avatars go (an element); none: a small floating group at the top right,
 *     follow(cursor)→ show that place (a click on an avatar), optional,
 *   });
 *   room.select(value)  // the brick's own selection (a cell), sent with the pointer
 *   room.redraw()       // the view moved (zoom, pan, another slide)
 *
 * The pointer is sent at most every 50 ms; touch screens send no pointer.
 */
export const HERE_SCRIPT = String.raw`(() => {
  if (window.dadaHere) return;
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const initials = (n) => String(n || "?").split(/[\s·.@_-]+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join("") || "?";
  const first = (n) => String(n || "").split(" · ")[0].split(" ")[0];
  const css = ${"`"}
:host { all: initial; color-scheme: inherit; }
.layer { position: fixed; inset: 0; pointer-events: none; z-index: 2147482000; overflow: hidden; }
.cur { position: absolute; left: 0; top: 0; transition: transform .09s linear, opacity .2s; will-change: transform; }
.cur svg { display: block; filter: drop-shadow(0 1px 1.5px rgba(0,0,0,.25)); }
.cur .tag { position: absolute; left: 16px; top: 19px; padding: 2px 7px; border-radius: 6px 9px 9px 9px; color: #fff; white-space: nowrap;
  font: 600 11.5px/1.45 "Inter Variable", Inter, ui-sans-serif, -apple-system, "Segoe UI", Helvetica, Arial, sans-serif; letter-spacing: .01em; }
.box { position: absolute; border: 2px solid; border-radius: 4px; transition: all .15s ease-out; }
.box .tag { position: absolute; left: -2px; top: -21px; padding: 1px 7px; border-radius: 5px 5px 5px 0; color: #fff; white-space: nowrap;
  font: 600 11px/1.6 "Inter Variable", Inter, ui-sans-serif, -apple-system, "Segoe UI", Helvetica, Arial, sans-serif; }
.box.agent { border-style: dashed; background: rgba(55,53,47,.04); animation: breathe 1.6s ease-in-out infinite; }
.box.agent .tag::before { content: ""; display: inline-block; width: 6px; height: 6px; border-radius: 50%; background: #ff9b85; margin-right: 6px; vertical-align: 1px; animation: blink 1s steps(2) infinite; }
@keyframes breathe { 50% { background: rgba(55,53,47,.09); } }
@keyframes blink { 50% { opacity: .2; } }
.avs { display: flex; align-items: center; pointer-events: auto; }
.avs.float { position: fixed; top: 10px; right: 12px; z-index: 2147482001; padding: 3px; border-radius: 99px; background: rgba(255,255,255,.92); box-shadow: 0 1px 4px rgba(0,0,0,.12); }
.av { width: 26px; height: 26px; margin-left: -3px; border-radius: 50%; border: 2px solid var(--ring, #fff); display: grid; place-items: center; color: #fff; cursor: pointer; padding: 0;
  font: 600 10px/1 "Inter Variable", Inter, ui-sans-serif, -apple-system, "Segoe UI", Helvetica, Arial, sans-serif; position: relative; }
.av:first-child { margin-left: 0; }
.grp { display: flex; align-items: center; }
.grp + .grp { margin-left: 8px; }
.av img { position: absolute; inset: 0; width: 100%; height: 100%; border-radius: 50%; }
.av.agent.busy::after { content: ""; box-sizing: border-box; position: absolute; right: -3px; bottom: -3px; width: 9px; height: 9px; border-radius: 50%; background: #ff9b85; border: 2px solid var(--ring, #fff); animation: blink 1s steps(2) infinite; }
.av.busy { z-index: 1; }
.av:hover { z-index: 2; }
.av:hover::before { content: attr(data-tip); position: absolute; top: calc(100% + 8px); right: 0; padding: 5px 9px; border-radius: 7px; background: var(--tip, #1f1e1c); color: var(--tip-ink, #fff); font: 500 12px/1.3 "Inter Variable", Inter, ui-sans-serif, -apple-system, "Segoe UI", sans-serif; white-space: nowrap; pointer-events: none; }
.av.more, .av.all { background: color-mix(in srgb, var(--tip, #1f1e1c) 9%, var(--ring, #fff)); color: var(--tip, #1f1e1c); cursor: default; }
/* A phone: their number stands for the faces. */
.av.all { display: none; }
@media (max-width: 460px) { .av, .grp { display: none; } .av.all { display: grid; margin: 0; } }
@media (prefers-reduced-motion: reduce) { .cur, .box { transition: none; } .box.agent, .box.agent .tag::before, .av.agent.busy::after { animation: none; } }
${"`"};

  function join(opts) {
    const ref = opts.ref;
    let me = null, people = [], es = null, closed = false, retry = 1000;
    let pointer = null, selection = null, lastSent = "", timer = 0, lastAt = 0;
    const host = document.createElement("dada-here");
    const root = host.attachShadow({ mode: "open" });
    root.innerHTML = "<style>" + css + "</style><div class='layer'></div>";
    const layer = root.querySelector(".layer");
    let avs = null;
    const mountAvatars = () => {
      const slot = typeof opts.slot === "string" ? document.querySelector(opts.slot) : opts.slot;
      if (opts.slot === false) return;
      if (slot) {
        const h = document.createElement("dada-here-avatars");
        const r = h.attachShadow({ mode: "open" });
        r.innerHTML = "<style>" + css + "</style><div class='avs'></div>";
        slot.appendChild(h);
        avs = r.querySelector(".avs");
      } else {
        avs = document.createElement("div");
        avs.className = "avs float";
        root.appendChild(avs);
      }
      avs.addEventListener("click", (e) => {
        const b = e.target.closest("[data-id]");
        const p = b && people.find((x) => x.id === b.dataset.id);
        if (p && p.cursor && opts.follow) opts.follow(p.cursor, p);
      });
    };
    (document.body || document.documentElement).appendChild(host);
    mountAvatars();

    const others = () => people.filter((p) => p.id !== me);
    const label = (p) => p.kind === "agent" ? (p.doing === "writing" ? first(p.name) + " modifie" : first(p.name)) : first(p.name);

    function paintAvatars() {
      if (!avs) return;
      // The others first, then me. Alone on a page with no bar of its own, no floating face.
      const list = others().concat(people.filter((p) => p.id === me));
      avs.style.display = list.length && (others().length || !avs.classList.contains("float")) ? "" : "none";
      // Two small groups, never mixed: the people, then the agents. Past four in a group, three faces and « +N ».
      const group = (some) => {
        const shown = some.length > 4 ? some.slice(0, 3) : some, rest = some.slice(shown.length);
        return some.length ? "<span class='grp'>" + shown.map((p) => "<button type='button' class='av " + (p.kind === "agent" ? "agent" + (p.doing === "writing" ? " busy" : "") : "") +
        "' data-id='" + esc(p.id) + "' style='background:" + esc(p.color) + "' data-tip='" + esc(p.name + (p.id === me ? " (toi)" : "") + (p.kind === "agent" ? (p.doing === "writing" ? " · modifie la page" : " · agent") : "")) + "'>" + esc(initials(p.name)) + (p.face ? "<img alt='' src='" + esc(p.face) + "'>" : "") + "</button>").join("") +
        (rest.length ? "<span class='av more' data-tip='" + esc(rest.map((p) => p.name).join(", ")) + "'>+" + rest.length + "</span>" : "") + "</span>" : "";
      };
      avs.innerHTML = group(list.filter((p) => p.kind !== "agent")) + group(list.filter((p) => p.kind === "agent")) +
        "<span class='av all' data-tip='" + esc(list.map((p) => p.name).join(", ")) + "'>" + list.length + "</span>";
    }

    const nodes = new Map();
    function draw() {
      const seen = new Set();
      for (const p of others()) {
        if (!p.cursor) continue;
        const box = opts.box ? opts.box(p.cursor, p) : null;
        const at = p.kind === "agent" ? null : opts.place(p.cursor, p);
        if (box) {
          const k = "b:" + p.id; seen.add(k);
          let n = nodes.get(k);
          if (!n) { n = document.createElement("div"); n.className = "box" + (p.kind === "agent" ? " agent" : ""); n.innerHTML = "<span class='tag'></span>"; layer.appendChild(n); nodes.set(k, n); }
          n.style.borderColor = p.color; n.firstChild.style.background = p.color; n.firstChild.textContent = label(p);
          n.style.left = box.x + "px"; n.style.top = box.y + "px"; n.style.width = box.w + "px"; n.style.height = box.h + "px";
        }
        if (at) {
          const k = "c:" + p.id; seen.add(k);
          let n = nodes.get(k);
          if (!n) {
            n = document.createElement("div"); n.className = "cur";
            n.innerHTML = "<svg width='21' height='23' viewBox='0 0 18 20'><path d='M2 1.5l13 7.6-5.9 1.3-2.9 5.8z' stroke='#fff' stroke-width='1.4' stroke-linejoin='round'/></svg><span class='tag'></span>";
            layer.appendChild(n); nodes.set(k, n);
          }
          n.querySelector("path").setAttribute("fill", p.color);
          const tag = n.querySelector(".tag"); tag.style.background = p.color; tag.textContent = first(p.name);
          n.style.opacity = "1";
          n.style.transform = "translate(" + Math.round(at.x) + "px," + Math.round(at.y) + "px)";
        }
      }
      for (const [k, n] of nodes) if (!seen.has(k)) { n.remove(); nodes.delete(k); }
    }
    let raf = 0;
    const redraw = () => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; draw(); }); };
    window.addEventListener("scroll", redraw, { passive: true, capture: true });
    window.addEventListener("resize", redraw);

    function flush() {
      timer = 0;
      const cursor = pointer || selection ? { ...(pointer ? { p: pointer } : {}), ...(selection ? { s: selection } : {}) } : null;
      const text = JSON.stringify(cursor);
      if (text === lastSent) return;
      lastSent = text; lastAt = Date.now();
      fetch("/id/api/here", { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ ref, kind: opts.kind, cursor }) }).catch(() => {});
    }
    const schedule = () => { if (!timer) timer = setTimeout(flush, Math.max(0, 50 - (Date.now() - lastAt))); };
    window.addEventListener("pointermove", (e) => {
      if (e.pointerType === "touch") return;
      pointer = opts.anchor(e.clientX, e.clientY);
      schedule();
    }, { passive: true });
    document.documentElement.addEventListener("pointerleave", () => { pointer = null; schedule(); });
    window.addEventListener("blur", () => { pointer = null; schedule(); });

    function connect() {
      if (closed) return;
      es = new EventSource("/id/api/here/stream?ref=" + encodeURIComponent(ref));
      es.addEventListener("here", (e) => {
        retry = 1000;
        try { const d = JSON.parse(e.data); me = d.me; people = d.people || []; } catch { return; }
        paintAvatars(); redraw();
        if (opts.onPeople) try { opts.onPeople(others()); } catch {}
      });
      es.onerror = () => { es.close(); setTimeout(connect, retry); retry = Math.min(retry * 2, 15000); };
    }
    connect();
    // Some cursors (a selection) are worth keeping fresh while the person stays.
    setInterval(() => { if (selection && Date.now() - lastAt > 20000) { lastSent = ""; schedule(); } }, 10000);

    return {
      select(value) { selection = value == null ? null : value; schedule(); },
      redraw,
      people: () => others(),
      leave() { closed = true; es && es.close(); host.remove(); },
    };
  }

  window.dadaHere = { join };
})();`;

/**
 * /id/deck-here.js: the deck's side of here.js. A spot is a slide and a place in it (fractions of
 * the slide), so it is the same on every screen. An agent's spot is the slide it changes.
 * Inside Dada's own page view the avatars are drawn by the page around it.
 */
export const DECK_HERE_SCRIPT = String.raw`(() => {
  const me = document.currentScript;
  const ref = me && me.dataset.ref;
  const track = document.querySelector(".track");
  if (!ref || !track || !window.dadaHere) return;
  let inDada = false;
  try { inDada = window.parent !== window && window.parent.location.origin === location.origin; } catch {}
  const slideOf = (id) => { const f = document.querySelector('.track .frame[data-id="' + CSS.escape(String(id)) + '"]'); return f && (f.querySelector(".slide") || f); };
  const onScreen = (r) => r.right > 0 && r.left < innerWidth && r.width > 0;
  const r4 = (n) => Math.round(n * 10000) / 10000;
  // Opened alone: the avatars sit in the deck's top bar, before its buttons.
  const slot = (() => {
    const grow = !inDada && document.querySelector(".top .grow");
    if (!grow) return undefined;
    const s = document.createElement("span");
    s.style.cssText = "display:flex;align-items:center;margin-right:10px";
    grow.after(s);
    return s;
  })();
  const goTo = (id) => {
    const frames = Array.prototype.slice.call(document.querySelectorAll(".track .frame"));
    const i = frames.findIndex((f) => f.getAttribute("data-id") === id);
    if (i >= 0) track.scrollTo({ left: i * track.clientWidth, behavior: "smooth" });
  };
  const room = window.dadaHere.join({
    ref, kind: "deck",
    slot: inDada ? false : slot,
    anchor(x, y) {
      const el = document.elementFromPoint(x, y);
      const fr = el && el.closest(".track .frame");
      const s = fr && (fr.querySelector(".slide") || fr);
      if (!s) return null;
      const r = s.getBoundingClientRect();
      return { slide: fr.getAttribute("data-id"), fx: r4((x - r.left) / (r.width || 1)), fy: r4((y - r.top) / (r.height || 1)) };
    },
    place(c) {
      if (!c.p) return null;
      const s = slideOf(c.p.slide); if (!s) return null;
      const r = s.getBoundingClientRect(); if (!onScreen(r)) return null;
      return { x: r.left + c.p.fx * r.width, y: r.top + c.p.fy * r.height };
    },
    box(c, p) {
      if (p.kind !== "agent" || !c.slide) return null;
      const s = slideOf(c.slide); if (!s) return null;
      const r = s.getBoundingClientRect(); if (!onScreen(r)) return null;
      return { x: r.left - 4, y: r.top - 4, w: r.width + 8, h: r.height + 8 };
    },
    follow(c) { goTo((c.p && c.p.slide) || c.slide); },
  });
  track.addEventListener("scroll", room.redraw, { passive: true });
  // Dada's page view asks to show someone's slide (a click on an avatar there).
  window.addEventListener("message", (e) => {
    if (e.source !== window.parent || !e.data || e.data.type !== "dada-here:follow") return;
    const p = room.people().find((x) => x.id === e.data.id);
    if (p && p.cursor) goTo((p.cursor.p && p.cursor.p.slide) || p.cursor.slide);
  });
})();`;
