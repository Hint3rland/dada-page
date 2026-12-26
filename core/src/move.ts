import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { DatabaseSync } from "node:sqlite";
import { publicFetch } from "./public-fetch.ts";
import { compareVersions } from "./updates.ts";
import { locale, tr } from "./lang/index.ts";

/**
 * Moving a whole Dada Page, from one's own server to the hosted offer or back.
 *
 * What travels is a backup (deploy/selfhost/backup.sh), without the settings file's secrets. It is put back at the
 * new address by deploy/selfhost/restore.sh, which calls move-rebase.ts. The old install is never changed.
 *
 *   To the hosted offer   the new, empty organisation gives a code. The server's own script (move.sh) makes the
 *                         archive and sends it there in parts; the host puts it in place.
 *   To one's own server   the host prepares the archive; `./move.sh receive '<code>'` on the server fetches it.
 *
 * A code is an address with a secret after the "#". Everything about a move is kept in files, in <data>/moves:
 * the database itself is replaced on the way, and the server's scripts read and write them too.
 */

export class MoveError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

/** The new place, waiting for an archive (in.json). */
export interface Incoming {
  id: string;
  token_hash: string;
  /** The code, shown again to the owner until it is used. */
  code: string;
  created_at: string;
  expires_at: string;
  status: "waiting" | "receiving" | "restoring" | "done" | "failed";
  size?: number;
  sha256?: string;
  message?: string;
}

/** An archive made by the host, to fetch from another server (out.json). */
export interface Outgoing {
  id: string;
  token_hash: string;
  code: string;
  created_at: string;
  expires_at: string;
  status: "preparing" | "ready" | "failed";
  size?: number;
  sha256?: string;
  message?: string;
}

/** This server sends its archive to an organisation (send.json). */
export interface Sending {
  id: string;
  code: string;
  by: string;
  created_at: string;
  status: "requested" | "backup" | "sending" | "restoring" | "done" | "failed";
  size?: number;
  sent?: number;
  message?: string;
  to: { org: string; domain: string; content: string };
  redirect?: "requested" | "on";
}

/** What an agent asked for: nothing happens before the owner confirms it (ask.json). */
export interface Asked {
  action: "send" | "receive" | "export";
  code?: string;
  agent: string;
  at: string;
}

const hash = (s: string) => createHash("sha256").update(s).digest("hex");
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
export const newMoveId = () => `mv_${randomBytes(8).toString("hex")}`;

export class Moves {
  readonly dir: string;
  constructor(dataDir: string) {
    this.dir = join(dataDir === ":memory:" ? join(process.env.TMPDIR ?? "/tmp", `dada-moves-${randomBytes(6).toString("hex")}`) : dataDir, "moves");
    mkdirSync(this.dir, { recursive: true });
  }
  read<T>(name: string): T | null {
    try {
      return JSON.parse(readFileSync(join(this.dir, name), "utf8")) as T;
    } catch {
      return null;
    }
  }
  write(name: string, value: object): void {
    const file = join(this.dir, name);
    writeFileSync(`${file}.tmp`, `${JSON.stringify(value)}\n`, { mode: 0o600 });
    renameSync(`${file}.tmp`, file);
  }
  remove(...names: string[]): void {
    for (const n of names) rmSync(join(this.dir, n), { force: true });
  }

  // ---------- receiving ----------
  readonly part = "in.part";
  readonly archive = "in.tar.gz";

  prepareIncoming(publicUrl: string): Incoming {
    this.remove(this.part, this.archive, "in-result.json");
    const { id, token, code } = newCode(publicUrl, "in");
    const m: Incoming = { id, token_hash: hash(token), code, created_at: new Date().toISOString(), expires_at: new Date(Date.now() + 2 * 86400_000).toISOString(), status: "waiting" };
    this.write("in.json", m);
    return m;
  }
  /** The state, with what the host wrote about it (in-result.json). */
  incoming(): Incoming | null {
    const m = this.read<Incoming>("in.json");
    if (!m) return null;
    const r = this.read<{ id: string; state: "done" | "failed"; message?: string }>("in-result.json");
    if (r?.id === m.id && m.status === "restoring") return { ...m, status: r.state, message: r.message };
    if ((m.status === "waiting" || m.status === "receiving") && Date.parse(m.expires_at) < Date.now()) return { ...m, status: "failed", message: tr("Ce code a expiré. Prépares-en un autre.") };
    return m;
  }
  incomingFor(id: string, token: string): Incoming | null {
    const m = this.incoming();
    return m && m.id === id && same(m.token_hash, hash(token)) ? m : null;
  }
  received(): number {
    try {
      return statSync(join(this.dir, this.part)).size;
    } catch {
      return 0;
    }
  }

  // ---------- sending out (hosted) ----------
  prepareOutgoing(publicUrl: string): Outgoing {
    const before = this.read<Outgoing>("out.json");
    if (before) this.remove(`${before.id}.tar.gz`);
    this.remove("out-result.json");
    const { id, token, code } = newCode(publicUrl, "out");
    const m: Outgoing = { id, token_hash: hash(token), code, created_at: new Date().toISOString(), expires_at: new Date(Date.now() + 7 * 86400_000).toISOString(), status: "preparing" };
    this.write("out.json", m);
    return m;
  }
  outgoing(): Outgoing | null {
    const m = this.read<Outgoing>("out.json");
    if (!m) return null;
    if (Date.parse(m.expires_at) < Date.now()) {
      this.remove("out.json", "out-result.json", `${m.id}.tar.gz`);
      return null;
    }
    const r = this.read<{ id: string; state: "done" | "failed"; size?: number; sha256?: string; message?: string }>("out-result.json");
    if (r?.id !== m.id) return m;
    return { ...m, status: r.state === "done" ? "ready" : "failed", size: r.size, sha256: r.sha256, message: r.message };
  }
  outgoingFor(id: string, token: string): Outgoing | null {
    const m = this.outgoing();
    return m && m.id === id && same(m.token_hash, hash(token)) ? m : null;
  }
  /** Old archives do not stay on the disk. */
  sweep(): void {
    this.outgoing();
    const m = this.read<Incoming>("in.json");
    if (m && m.status !== "restoring" && Date.parse(m.expires_at) < Date.now()) this.remove(this.part, this.archive);
  }
}

function newCode(publicUrl: string, side: "in" | "out") {
  const id = newMoveId();
  const token = randomBytes(24).toString("base64url");
  return { id, token, code: `${publicUrl}/id/move/${side}/${id}#${token}` };
}

export interface Code {
  url: string;
  origin: string;
  id: string;
  token: string;
}

export function readCode(raw: string, side: "in" | "out"): Code {
  const m = /^(https?:\/\/[^/\s#?@]+)\/id\/move\/(in|out)\/(mv_[a-f0-9]{16})#([A-Za-z0-9_-]{32})$/.exec(raw.trim());
  if (!m || m[2] !== side) throw new MoveError(tr("Ce code n'est pas complet. Copie-le en entier, avec la partie après le #."));
  const host = new URL(m[1]!).hostname;
  if (!m[1]!.startsWith("https://") && host !== "localhost" && host !== "127.0.0.1") throw new MoveError(tr("Ce code doit commencer par https://"));
  return { url: `${m[1]}/id/move/${side}/${m[3]}`, origin: m[1]!, id: m[3]!, token: m[4]! };
}

/** Nothing made here yet: no folder, page, media, canvas or sheet, and one person at most. */
export function isEmptyInstall(db: DatabaseSync): boolean {
  const have = new Set((db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((t) => t.name));
  for (const t of ["lib_folders", "lib_items", "media_files", "canvases", "sheets", "tasks"]) {
    if (have.has(t) && db.prepare(`SELECT 1 FROM "${t}" LIMIT 1`).get()) return false;
  }
  return !have.has("users") || (db.prepare("SELECT COUNT(*) AS n FROM users").get() as { n: number }).n <= 1;
}

/** An archive never goes to an older version: its databases could not be read there. */
export function versionProblem(from: string, here: string): string | null {
  // Only the numbers: a build made between two releases (v1.1.0-abc123) reads the same databases.
  const base = (v: string) => /^v?\d{1,6}\.\d{1,6}\.\d{1,6}/.exec(v)?.[0] ?? "";
  return compareVersions(base(from), base(here)) > 0 ? tr`L'archive vient de la version ${from}, plus récente que celle d'arrivée (${here}). Mets d'abord l'arrivée à jour.` : null;
}

export async function sha256File(file: string): Promise<string> {
  const h = createHash("sha256");
  for await (const chunk of createReadStream(file)) h.update(chunk as Buffer);
  return h.digest("hex");
}

export interface Welcome {
  org: string;
  domain: string;
  content: string;
  version: string;
  status: Incoming["status"];
  received: number;
  limit: number | null;
  message?: string;
}

async function ask<T>(url: string, token: string, init: RequestInit = {}, fetcher: typeof fetch = fetch): Promise<T> {
  const res = await fetcher(url, { redirect: "error", signal: AbortSignal.timeout(30_000), ...init, headers: { authorization: `Bearer ${token}`, ...(init.headers as Record<string, string>) } });
  const body = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new MoveError(body.error ?? `HTTP ${res.status}`, res.status);
  return body;
}
/** From the app itself, for an address someone typed: public addresses only, and nothing said about the others. */
export async function askPlace(c: Code, allowPrivate = false): Promise<Welcome> {
  const res = await publicFetch(c.url, { bearer: c.token, allowPrivate, timeoutMs: 30_000 });
  return (await res.json()) as Welcome;
}

/** Can the new place take this? Asked again just before the long work: its plan may have changed since. */
export async function placeReady(c: Code, version: string, used: number, f: typeof fetch = fetch): Promise<void> {
  const place = await ask<Welcome>(c.url, c.token, {}, f);
  if (place.status !== "waiting" && place.status !== "receiving") throw new MoveError(tr("Ce code a déjà servi. Prépares-en un autre."));
  const old = versionProblem(version, place.version);
  if (old) throw new MoveError(old);
  const go = (n: number) => tr`${(n / 1e9).toLocaleString(locale(), { maximumFractionDigits: 1 })} Go`;
  if (place.limit !== null && used > place.limit) throw new MoveError(tr`Il faut ${go(used)}, et la nouvelle organisation a ${go(place.limit)}. Ajoute l'option Stockage dans son abonnement, puis réessaie.`);
}

const PART = 32 * 1024 * 1024;
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface SendInput {
  code: Code;
  file: string;
  about: { version: string; people: number; owners: string[] };
  progress?: (p: { status: Sending["status"]; sent?: number; size?: number }) => void;
  partBytes?: number;
  waitMs?: number;
  fetch?: typeof fetch;
}

/** Sends the archive in parts, goes on where it stopped, then waits until the new place is ready. */
export async function sendArchive(input: SendInput): Promise<void> {
  const { code, file } = input;
  const f = input.fetch ?? fetch;
  const wait = input.waitMs ?? 5000;
  const size = statSync(file).size;
  const sha256 = await sha256File(file);
  const json = { "content-type": "application/json" };
  await ask(code.url, code.token, { method: "POST", headers: json, body: JSON.stringify({ ...input.about, size, sha256 }) }, f);
  const partBytes = input.partBytes ?? PART;
  // A refusal is final. A cut, a busy server or too many requests: try again, a little later each time.
  const final = (error: unknown) => error instanceof MoveError && error.status < 500 && ![408, 409, 429].includes(error.status);
  // Read part by part: Node's openAsBlob loses the end of a file over 4 GB.
  const archive = await open(file, "r");
  try {
    let received: number | null = null;
    for (let failures = 0; ; ) {
      try {
        received ??= (await ask<Welcome>(code.url, code.token, {}, f)).received;
        if (received >= size) break;
        input.progress?.({ status: "sending", sent: received, size });
        const part = Buffer.alloc(Math.min(partBytes, size - received));
        const { bytesRead } = await archive.read(part, 0, part.length, received);
        if (bytesRead !== part.length) throw new MoveError(tr("L'archive a changé pendant l'envoi."));
        const next: { received: number } = await ask(`${code.url}?offset=${received}`, code.token, { method: "PUT", headers: { "content-type": "application/octet-stream" }, body: part, signal: AbortSignal.timeout(15 * 60_000) }, f);
        if (!(next.received > received)) throw new Error(tr("Rien n'est arrivé."));
        received = next.received;
        failures = 0;
      } catch (error) {
        if (final(error) || ++failures > 8) throw error;
        // Ask again what has arrived: part of what was cut may be there.
        received = null;
        await pause(Math.min(60_000, wait * failures));
      }
    }
  } finally {
    await archive.close();
  }
  input.progress?.({ status: "sending", sent: size, size });
  // The other side reads the whole archive again before it answers: on a large one the answer may be lost on the way.
  for (let failures = 0; ; ) {
    try {
      await ask(`${code.url}/done`, code.token, { method: "POST", signal: AbortSignal.timeout(15 * 60_000) }, f);
      break;
    } catch (error) {
      if (final(error) || ++failures > 60) throw error;
      await pause(wait);
    }
  }
  input.progress?.({ status: "restoring", sent: size, size });
  // The new place stops and starts again while it is put in place: no answer is normal for a while.
  for (let i = 0; i < 1440; i++) {
    await pause(wait);
    const s = await ask<Welcome>(code.url, code.token, {}, f).catch(() => null);
    if (s?.status === "done") return;
    if (s?.status === "failed") throw new MoveError(s.message ?? tr("La mise en place a échoué."));
  }
  throw new MoveError(tr("La mise en place prend trop de temps. Regarde l'état dans la nouvelle organisation."));
}

/** Fetches an archive the host prepared, goes on where it stopped, and checks it is whole. */
export async function fetchArchive(code: Code, file: string, opts: { waitMs?: number; log?: (s: string) => void; fetch?: typeof fetch } = {}): Promise<void> {
  const f = opts.fetch ?? fetch;
  const wait = opts.waitMs ?? 10_000;
  const about = async () => ask<{ status: Outgoing["status"]; size: number; sha256: string; message?: string }>(`${code.url}/about`, code.token, {}, f);
  let info = await about();
  while (info.status === "preparing") {
    opts.log?.("The archive is still being prepared. Waiting.");
    await pause(wait);
    info = await about();
  }
  if (info.status !== "ready") throw new MoveError(info.message ?? "The archive could not be prepared.");
  const part = `${file}.part`;
  for (let failures = 0, before = 0; ; ) {
    const have = existsSync(part) ? statSync(part).size : 0;
    if (have >= info.size) break;
    // Cut, but it went on in between: a long download may be cut often.
    if (have > before) failures = 0;
    before = have;
    try {
      const res = await f(code.url, { redirect: "error", headers: { authorization: `Bearer ${code.token}`, range: `bytes=${have}-` } });
      if (res.status !== 206 && !(res.status === 200 && have === 0)) throw new MoveError(`HTTP ${res.status}`, res.status);
      await pipeline(Readable.fromWeb(res.body as never), createWriteStream(part, { flags: "a", mode: 0o600 }));
    } catch (error) {
      if (error instanceof MoveError && error.status < 500) throw error;
      if (++failures > 8) throw error;
      await pause(wait);
    }
  }
  if ((await sha256File(part)) !== info.sha256) {
    rmSync(part, { force: true });
    throw new MoveError("The archive arrived damaged. Run the command again.");
  }
  renameSync(part, file);
  chmodSync(file, 0o600);
}
