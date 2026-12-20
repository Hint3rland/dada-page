/**
 * The plugin's work, without Obsidian: easy to test.
 *
 * 1. Send: the notes of the chosen folders (all the vault when none is chosen) that changed since last time,
 *    and the ones that are gone, so Dada Page and the person's agents can find them. Nothing is changed in them.
 * 2. Receive: a Markdown copy of the Docs, Sheets, Decks and Canvases the person sees in Dada Page, in one
 *    folder of the vault ("Dada Page" by default). That folder is a copy: it is never sent back.
 */

export interface Settings {
  server: string;
  key: string;
  /** Folders of the vault to send, one per line. Empty: the whole vault. */
  folders: string;
  /** Where the copy of Dada goes. */
  dadaFolder: string;
  /** Minutes between two rounds. 0: only by hand. */
  every: number;
  /** Receive the copy of Dada. */
  receive: boolean;
}

export const DEFAULTS: Settings = { server: "", key: "", folders: "", dadaFolder: "Dada Page", every: 15, receive: true };

export interface State {
  /** What was sent: path → modified time. */
  sent: Record<string, number>;
  /** Where the copy of Dada stands. */
  since: string | null;
  lastRun: string | null;
  lastError: string | null;
}

export const EMPTY_STATE: State = { sent: {}, since: null, lastRun: null, lastError: null };

export interface NoteFile {
  path: string;
  mtime: number;
}

export interface VaultLike {
  name: string;
  notes(): NoteFile[];
  read(path: string): Promise<string>;
  /** Writes a file, making its folders. */
  write(path: string, content: string): Promise<void>;
}

export interface HttpLike {
  (req: { url: string; method: "GET" | "POST"; headers: Record<string, string>; body?: string }): Promise<{ status: number; json: unknown }>;
}

export interface Result {
  sent: number;
  removed: number;
  received: number;
  errors: string[];
}

const BATCH = 100;
/** Notes bigger than this are not sent (Dada keeps 200 000 characters per file). */
const MAX_NOTE = 1_000_000;

export function cleanServer(url: string): string {
  return url.trim().replace(/\/+$/, "").replace(/\/id$/, "");
}

export function folderList(folders: string): string[] {
  return folders
    .split(/\n|,/)
    .map((f) => f.trim().replace(/^\/+|\/+$/g, ""))
    .filter(Boolean);
}

/** Is this note one to send? */
export function wanted(path: string, s: Settings): boolean {
  if (!path.toLowerCase().endsWith(".md")) return false;
  const dada = s.dadaFolder.replace(/^\/+|\/+$/g, "");
  if (dada && (path === dada || path.startsWith(`${dada}/`))) return false;
  if (path.startsWith(".")) return false;
  const only = folderList(s.folders);
  return !only.length || only.some((f) => path === f || path.startsWith(`${f}/`));
}

/** A path from Dada made safe for the vault, under the Dada folder. */
export function localPath(s: Settings, path: string): string {
  const parts = path
    .split("/")
    .map((p) => p.replace(/[\\:*?"<>|#^[\]]/g, "-").replace(/^\.+/, "").trim())
    .filter(Boolean);
  return [s.dadaFolder.replace(/^\/+|\/+$/g, "") || "Dada Page", ...parts].join("/");
}

export class DadaError extends Error {}

export async function call(http: HttpLike, s: Settings, method: "GET" | "POST", path: string, body?: unknown): Promise<any> {
  if (!s.server || !s.key) throw new DadaError("Ajoutez l'adresse de Dada Page et la clé dans les réglages du plugin.");
  const r = await http({
    url: `${cleanServer(s.server)}/id/api/obsidian/${path}`,
    method,
    headers: { authorization: `Bearer ${s.key.trim()}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = (r.json ?? {}) as { error?: string };
  if (r.status === 401) throw new DadaError(data.error ?? "Clé refusée. Créez-en une dans Dada Page > Réglages > Outils reliés.");
  if (r.status < 200 || r.status >= 300) throw new DadaError(data.error ?? `Dada Page a répondu ${r.status}.`);
  return data;
}

/** One round: send, then receive. The state given is changed in place; save it after. */
export async function syncOnce(vault: VaultLike, http: HttpLike, s: Settings, state: State, now = new Date()): Promise<Result> {
  const out: Result = { sent: 0, removed: 0, received: 0, errors: [] };
  // Send what changed, and what is gone.
  const notes = vault.notes().filter((n) => wanted(n.path, s));
  const here = new Set(notes.map((n) => n.path));
  const changed = notes.filter((n) => state.sent[n.path] !== n.mtime);
  const gone = Object.keys(state.sent).filter((p) => !here.has(p));
  for (let i = 0; i < changed.length || (i === 0 && gone.length); i += BATCH) {
    const batch = changed.slice(i, i + BATCH);
    const payload: { path: string; content: string; mtime: number }[] = [];
    for (const n of batch) {
      const content = await vault.read(n.path);
      if (content.length > MAX_NOTE) {
        out.errors.push(`${n.path} : trop long, pas envoyé.`);
        continue;
      }
      payload.push({ path: n.path, content, mtime: n.mtime });
    }
    const deleted = i === 0 ? gone : [];
    const r = (await call(http, s, "POST", "notes", { vault: vault.name, notes: payload, deleted })) as { saved: number; removed: number };
    for (const n of batch) state.sent[n.path] = n.mtime;
    for (const p of deleted) delete state.sent[p];
    out.sent += r.saved;
    out.removed += r.removed;
  }
  // Receive the copy of Dada.
  if (s.receive) {
    for (let round = 0; round < 50; round++) {
      const r = (await call(http, s, "GET", `export${state.since ? `?since=${encodeURIComponent(state.since)}` : ""}`)) as {
        items: { path: string; content: string }[];
        errors: string[];
        next_since: string | null;
        more: boolean;
      };
      for (const item of r.items) {
        await vault.write(localPath(s, item.path), item.content);
        out.received++;
      }
      out.errors.push(...(r.errors ?? []));
      if (r.next_since) state.since = r.next_since;
      if (!r.more) break;
    }
  }
  state.lastRun = now.toISOString();
  state.lastError = null;
  return out;
}

export function summary(r: Result): string {
  const parts = [];
  if (r.sent) parts.push(`${r.sent} note${r.sent > 1 ? "s" : ""} envoyée${r.sent > 1 ? "s" : ""}`);
  if (r.removed) parts.push(`${r.removed} retirée${r.removed > 1 ? "s" : ""}`);
  if (r.received) parts.push(`${r.received} copie${r.received > 1 ? "s" : ""} de Dada reçue${r.received > 1 ? "s" : ""}`);
  return parts.length ? `Dada Page : ${parts.join(", ")}.` : "Dada Page : rien de nouveau.";
}
