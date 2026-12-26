import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import type { Store } from "./db.ts";
import { MediaError } from "./media.ts";
import { CELL_BILLING } from "./usage.ts";
import { decimal, tr } from "./lang/index.ts";

/**
 * How much room a hosted organisation has for its files. The plan gives a base (DADA_BASE_STORAGE_GB,
 * 5 by default), and the "Stockage" option adds 500 GB or 1 TB. A self-hosted install has no limit:
 * its disk is its own.
 */
const GB = 1e9;
const OPTION_GB: Record<string, number> = { storage_500: 500, storage_1000: 1000 };

export class StorageQuota {
  private cache: { at: number; bytes: number } | null = null;

  constructor(
    private readonly store: Store,
    private readonly dataDir: string,
    private readonly hosted: boolean,
    private readonly env: NodeJS.ProcessEnv = process.env,
  ) {}

  /** The limit in bytes, or null when there is none. */
  limit(): number | null {
    if (!this.hosted) return null;
    const base = Number(this.env["DADA_BASE_STORAGE_GB"] ?? 5);
    let gb = Number.isFinite(base) && base >= 0 ? base : 5;
    try {
      const opts = (JSON.parse(this.store.getSetting(CELL_BILLING) ?? "{}") as { options?: string[] }).options ?? [];
      for (const o of opts) gb += OPTION_GB[o] ?? 0;
    } catch {
      /* no plan yet */
    }
    return gb * GB;
  }

  /** Bytes used by the files, counted at most once a minute (walking the folder costs a little). */
  used(now = Date.now()): number {
    if (this.dataDir === ":memory:") return 0;
    if (!this.cache || now - this.cache.at > 60_000) this.cache = { at: now, bytes: dirBytes(this.dataDir) };
    return this.cache.bytes;
  }

  /** Refuses a new file that would not fit. */
  check(extra: number): void {
    const limit = this.limit();
    if (limit === null) return;
    const used = this.used();
    if (used + Math.max(0, extra) > limit) {
      throw new MediaError(
        413,
        tr`Le stockage de l'organisation est plein (${fmt(used)} sur ${fmt(limit)}). Un propriétaire peut ajouter de la place dans Abonnement.`,
      );
    }
    // Counted again soon: the new file is on its way.
    if (this.cache) this.cache.bytes += Math.max(0, extra);
  }

  state(): { used: number; limit: number | null } {
    return { used: this.used(), limit: this.limit() };
  }
}

export function fmt(bytes: number): string {
  if (bytes >= 1000 * GB) return tr`${decimal((bytes / (1000 * GB)).toFixed(1).replace(".0", ""))} To`;
  if (bytes >= GB) return tr`${decimal((bytes / GB).toFixed(1).replace(".0", ""))} Go`;
  return tr`${Math.max(0, Math.round(bytes / 1e6))} Mo`;
}

function dirBytes(dir: string, depth = 0): number {
  if (depth > 12) return 0;
  let total = 0;
  let entries: string[] = [];
  try {
    entries = readdirSync(dir);
  } catch {
    return 0;
  }
  for (const name of entries) {
    const p = join(dir, name);
    try {
      const st = statSync(p);
      total += st.isDirectory() ? dirBytes(p, depth + 1) : st.size;
    } catch {
      /* gone meanwhile */
    }
  }
  return total;
}
