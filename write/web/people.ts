/**
 * Who can be tagged with "@" in a comment: the team's agents first, then
 * the people. In a full install they come from core (same site, under /id);
 * alone, the editor offers a generic agent and the people in the document.
 */
import { tr } from "./lang.js";
export interface Taggable {
  name: string;
  kind: "agent" | "person";
  detail?: string;
  id?: string;
}

let cache: { at: number; list: Taggable[] } | null = null;

async function json<T>(path: string): Promise<T | null> {
  try {
    const r = await fetch(path, { credentials: "same-origin" });
    if (!r.ok || !(r.headers.get("content-type") ?? "").includes("json")) return null;
    return (await r.json()) as T;
  } catch {
    return null;
  }
}

async function load(): Promise<Taggable[]> {
  if (cache && Date.now() - cache.at < 60_000) return cache.list;
  const [agents, people] = await Promise.all([
    json<{ agents: { id: string; name: string; status: string; label?: string; mine?: boolean }[] }>("/id/api/agents"),
    json<{ people: { id: string; name: string; email?: string; me?: boolean }[] }>("/id/api/mentions/people?q="),
  ]);
  const list: Taggable[] = [];
  for (const a of agents?.agents ?? []) if (a.status !== "revoked") list.push({ name: a.name, kind: "agent", id: a.id, detail: a.mine ? tr("Ton agent") : a.label ?? tr("Agent") });
  if (!list.some((t) => t.kind === "agent")) list.push({ name: tr("Agent"), kind: "agent", detail: tr("Ton agent") });
  for (const p of people?.people ?? []) if (!p.me) list.push({ name: p.name, kind: "person", id: p.id, detail: p.email });
  cache = { at: Date.now(), list };
  return list;
}

const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** Matches for what follows "@", agents first. Adds the people present in the document. */
export async function searchTaggable(q: string, present: string[]): Promise<Taggable[]> {
  const list = [...(await load())];
  for (const name of present) if (!list.some((t) => t.name === name)) list.push({ name, kind: "person", detail: tr("Dans le document") });
  const f = fold(q);
  return list.filter((t) => fold(t.name).includes(f)).slice(0, 8);
}

/** The agents' names, to know whether a comment asks an agent. */
export async function agentNames(): Promise<string[]> {
  return (await load()).filter((t) => t.kind === "agent").map((t) => t.name);
}

/** Tells core to notify the people tagged in a comment (e-mail), when core can. */
export async function notifyPeople(names: string[], excerpt: string, title: string) {
  const list = await load();
  const ids = list.filter((t) => t.kind === "person" && t.id && names.includes(t.name)).map((t) => t.id!);
  if (!ids.length) return;
  await fetch("/id/api/mentions", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url: location.href, page_title: title, excerpt: excerpt.slice(0, 280), people: ids }),
  }).catch(() => undefined);
}

/** "@Léa" names found in a comment text, among the known ones. */
export function taggedIn(text: string, names: string[]): string[] {
  return names.filter((n) => new RegExp(`@${n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\d])`, "iu").test(text));
}
