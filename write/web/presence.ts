/** Who is in the document, from the shared presence. */
export interface Person {
  /** One per person or agent, however many tabs they have open. */
  key: string;
  name: string;
  color: string;
  agent: boolean;
  /** An agent's own avatar, the same as in Réglages > Agents. */
  face?: string;
  me: boolean;
  since: number;
}

interface Seen {
  name?: string;
  color?: string;
  agent?: string;
  id?: string;
}

/**
 * Each open tab is its own connection. The same person in three tabs is shown once:
 * by account id, or for a guest by the name and colour kept in their browser.
 */
export function whoIsHere(
  states: Map<number, Record<string, unknown>>,
  myClientId: number,
  isAgentName: (name: string) => boolean,
  firstSeen: Map<number, number>,
): Person[] {
  const byKey = new Map<string, Person>();
  states.forEach((state, clientId) => {
    const u = state.user as Seen | undefined;
    if (!u?.name) return;
    if (!firstSeen.has(clientId)) firstSeen.set(clientId, Date.now());
    const since = firstSeen.get(clientId)!;
    const me = clientId === myClientId;
    const key = u.id || `${u.name}|${u.color ?? ""}`;
    const known = byKey.get(key);
    if (known) {
      known.me ||= me;
      known.since = Math.min(known.since, since);
      return;
    }
    byKey.set(key, {
      key,
      name: u.name,
      color: u.color ?? "#999",
      // An older agent connection only has its name; a signed-in person is never taken for one.
      agent: u.agent === "true" || (!me && !u.id && isAgentName(u.name)),
      face: u.agent === "true" && /^agt_[a-f0-9]{16}$/.test(u.id ?? "") ? `/id/avatars/${u.id}.svg` : undefined,
      me,
      since,
    });
  });
  return [...byKey.values()].sort((a, b) => Number(b.me) - Number(a.me));
}
