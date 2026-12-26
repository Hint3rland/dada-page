
/**
 * Who I am in the editor: a name and a cursor colour.
 *
 * In a full install, the account of the person signed in to core (same site,
 * under /id). Alone, a guest name kept in this browser.
 */
import { tr } from "./lang.js";
const COLORS = ["#3B82F6", "#10B981", "#8B5CF6", "#EC4899", "#0EA5E9", "#14B8A6", "#6366F1", "#D946EF"];

export interface Me {
  /** The account's id. Missing for a guest. */
  id?: string;
  name: string;
  color: string;
}

let account: Me | null = null;

/** Asks core who is signed in. Called once, before the first render: the editor keeps the name it starts with. */
export async function loadAccount(): Promise<void> {
  try {
    const r = await fetch("/id/api/mentions/people?q=", { credentials: "same-origin", signal: AbortSignal.timeout(4000) });
    if (!r.ok || !(r.headers.get("content-type") ?? "").includes("json")) return;
    const { people } = (await r.json()) as { people?: { id: string; name: string; me?: boolean }[] };
    const mine = people?.find((p) => p.me);
    if (mine) account = { id: mine.id, name: mine.name, color: colorOf(mine.id) };
  } catch {
    // No core, or it does not answer: a guest.
  }
}

/** The same colour for the same account, in every browser. */
function colorOf(id: string): string {
  let h = 0;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return COLORS[h % COLORS.length]!;
}

export function me(): Me {
  if (account) return account;
  const saved = localStorage.getItem("dada-write-me");
  if (saved) return JSON.parse(saved);
  const fresh = {
    name: tr`Invité ${Math.floor(Math.random() * 90 + 10)}`,
    color: COLORS[Math.floor(Math.random() * COLORS.length)]!,
  };
  localStorage.setItem("dada-write-me", JSON.stringify(fresh));
  return fresh;
}

export function setMyName(name: string) {
  localStorage.setItem("dada-write-me", JSON.stringify({ ...me(), name }));
}
