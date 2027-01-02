/** What the two halves of a technique share: the error, and reading one field an agent sent (see techniques.ts and technique-stages.ts). */

export class TechniqueError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code?: string,
  ) {
    super(message);
  }
}

export const plain = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").replace(/[’‘]/g, "'").toLowerCase().trim();

export const LIMITS = { title: 90, summary: 300, line: 600, prompt: 12_000, items: 20, time: 120 } as const;

export function text(value: unknown, field: string, max: number, required = false): string | null {
  if (value === undefined || value === null || (typeof value === "string" && !value.trim())) {
    if (required) throw new TechniqueError(400, `${field} is missing.`);
    return null;
  }
  if (typeof value !== "string") throw new TechniqueError(400, `${field} must be a text.`);
  const out = value.trim();
  if (out.length > max) throw new TechniqueError(400, `${field} is too long: ${out.length} characters, ${max} at most.`);
  return out;
}

export function lines(value: unknown, field: string): string[] {
  if (value === undefined || value === null) return [];
  const list = typeof value === "string" ? [value] : value;
  if (!Array.isArray(list)) throw new TechniqueError(400, `${field} must be a list of texts.`);
  if (list.length > LIMITS.items) throw new TechniqueError(400, `${field}: ${LIMITS.items} lines at most.`);
  return list.map((l) => text(l, field, LIMITS.line)).filter((l): l is string => l !== null);
}

/** The names of the team's projects left in a text. Part of another word is not a name. */
export function namesIn(said: string, names: string[]): string[] {
  const all = plain(said);
  return [...new Set(names)].filter((n) => plain(n).length > 3 && new RegExp(`(^|[^\\p{L}\\p{N}])${plain(n).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}($|[^\\p{L}\\p{N}])`, "u").test(all));
}
