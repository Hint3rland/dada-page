import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { MoveError } from "./move.ts";

/**
 * A whole Dada Page that changes address (self-hosted to hosted, or the other way).
 *
 * restore.sh puts a backup's files in place, then this makes them right for the new address, before anything starts:
 *   - links to the old address, in the databases, the pages and the versions kept with git;
 *   - the library's sign-ins: it knows each person by "oidc:<address>/id", so without this nobody would be recognised;
 *   - what belongs to the old install goes: sessions, sign-in keys, agents' sign-ins, the link to an account, the plan.
 * People, roles, pages, versions, comments, tasks, media and the agents' permanent keys stay.
 *
 * The files may come from someone else's server. Nothing in them is trusted: see `refuseUnsafe`.
 */

export interface Address {
  /** The app's domain, e.g. pages.example.com */
  domain: string;
  /** The separate domain of the pages' content, e.g. example-pages.com */
  content: string;
}

const HOST = /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9-]{2,63}$/;
export function checkAddress(a: Address): Address {
  const out = { domain: a.domain.trim().toLowerCase(), content: a.content.trim().toLowerCase().replace(/^\*\./, "") };
  if (!HOST.test(out.domain) || !HOST.test(out.content)) throw new MoveError(`Not an address: ${a.domain} / ${a.content}`);
  return out;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Rewrites links from the old address to the new one, in any text (HTML, JSON, encoded addresses). */
export function linkRewriter(from: Address, to: Address): (text: string) => string {
  // Never inside a longer name: https://pages.example.com.other.org stays.
  const end = "(?![A-Za-z0-9-]|\\.[A-Za-z0-9])";
  const sep = "(:\\/\\/|:\\\\\\/\\\\\\/|%3A%2F%2F)";
  const app = new RegExp(`(https?)${sep}${escapeRe(from.domain)}${end}`, "gi");
  const page = new RegExp(`(https?)${sep}([0-9a-f]{32,64})\\.${escapeRe(from.content)}${end}`, "gi");
  return (text) => {
    if (!text.includes(from.domain) && !text.includes(from.content)) return text;
    // The new address is always https.
    return text
      .replace(page, (_m, _p: string, s: string, token: string) => `https${s}${token}.${to.content}`)
      .replace(app, (_m, _p: string, s: string) => `https${s}${to.domain}`);
  };
}

const quote = (name: string) => `"${name.replace(/"/g, '""')}"`;
const tables = (db: DatabaseSync) => (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as { name: string }[]).map((t) => t.name);

/** Rewrites every text of a database. Returns how many values changed. */
export function rewriteDatabase(db: DatabaseSync, rewrite: (s: string) => string, needles: string[]): number {
  let changed = 0;
  db.function("dada_rewrite", { deterministic: true }, (v) => (typeof v === "string" ? rewrite(v) : (v as never)));
  const where = (c: string) => needles.map(() => `instr(${c}, ?) > 0`).join(" OR ");
  for (const table of tables(db)) {
    for (const col of db.prepare(`PRAGMA table_info(${quote(table)})`).all() as { name: string }[]) {
      const c = quote(col.name);
      const r = db.prepare(`UPDATE ${quote(table)} SET ${c} = dada_rewrite(${c}) WHERE typeof(${c}) = 'text' AND (${where(c)}) AND dada_rewrite(${c}) != ${c}`).run(...needles);
      changed += Number(r.changes);
    }
  }
  return changed;
}

const empty = (db: DatabaseSync, names: string[]) => {
  const have = new Set(tables(db));
  for (const n of names) if (have.has(n)) db.exec(`DELETE FROM ${quote(n)}`);
};

function* files(dir: string): Generator<string> {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) yield* files(p);
    else yield p;
  }
}

/** Only plain files and folders: a link in the archive could make a service read or write elsewhere. */
export function refuseUnsafe(dir: string): void {
  for (const p of files(dir)) if (!lstatSync(p).isFile()) throw new MoveError(`Not a plain file: ${relative(dir, p)}`);
}

export interface RebaseInput {
  /** Core's data folder (core.sqlite). */
  core: string;
  /** The library's volume (data/artifact-server.db). */
  library: string;
  from: Address;
  to: Address;
  /** Must be an active owner in the data, or nobody could get in (the hosted organisation's subscriber). */
  owner?: string;
}

export interface RebaseReport {
  links: number;
  pages: number;
  versions: number;
  people: number;
  owners: string[];
}

export function rebase(input: RebaseInput): RebaseReport {
  const from = checkAddress(input.from);
  const to = checkAddress(input.to);
  refuseUnsafe(input.core);
  refuseUnsafe(input.library);
  const same = from.domain === to.domain && from.content === to.content;
  const rewrite = linkRewriter(from, to);
  const needles = [from.domain, from.content];
  const report: RebaseReport = { links: 0, pages: 0, versions: 0, people: 0, owners: [] };

  const coreFile = join(input.core, "core.sqlite");
  const libFile = join(input.library, "data", "artifact-server.db");
  if (!existsSync(coreFile) || !existsSync(libFile)) throw new MoveError("This archive is not a whole Dada Page: its databases are missing.");

  const db = new DatabaseSync(coreFile);
  try {
    if ((db.prepare("PRAGMA integrity_check").get() as { integrity_check: string }).integrity_check !== "ok") throw new MoveError("The accounts database is damaged.");
    const owners = db.prepare("SELECT u.email FROM users u JOIN memberships m ON m.user_id = u.id WHERE m.role = 'owner' AND m.status = 'active'").all() as { email: string }[];
    report.owners = owners.map((o) => o.email);
    if (!same && !report.owners.length) throw new MoveError("This archive has no active owner.");
    if (input.owner && !report.owners.includes(input.owner.trim().toLowerCase())) throw new MoveError("The owner of the new place is not an owner in this archive.");
    // Files are kept under these ids: a made-up one could point outside the folder.
    const mediaTable = tables(db).includes("media_files") ? (db.prepare("SELECT id FROM media_files").all() as { id: string }[]) : [];
    if (mediaTable.some((m) => !/^med_[a-f0-9]{32}$/.test(m.id))) throw new MoveError("The media list is damaged.");
    report.people = (db.prepare("SELECT COUNT(*) AS n FROM memberships WHERE status = 'active'").get() as { n: number }).n;

    // The same address: a plain restore. Everything stays, sign-ins included.
    if (same) return { ...report, versions: rewriteGit(join(input.core, "git"), rewrite, needles, true) };

    db.exec("PRAGMA foreign_keys = OFF; BEGIN");
    report.links += rewriteDatabase(db, rewrite, needles);
    // What belongs to the old install. Sign-in keys are made again at start: an old session or token opens nothing here.
    empty(db, ["sessions", "login_flows", "oidc_store", "transfers_out", "transfers_in", "install_backup"]);
    const drop = ["oidc.jwks", "oidc.cookie_keys", "setup.token", "install.id", "hub.link", "hub.share", "cell.max_members", "cell.billing"];
    db.prepare(`DELETE FROM settings WHERE key IN (${drop.map(() => "?").join(", ")})`).run(...drop);
    const have = new Set(tables(db));
    // A support access opened at the old place ends here.
    if (have.has("support_grants")) {
      db.exec("UPDATE memberships SET status = 'disabled' WHERE user_id IN (SELECT user_id FROM support_grants WHERE user_id IS NOT NULL)");
      db.prepare("UPDATE support_grants SET ended_at = COALESCE(ended_at, ?), expires_at = min(expires_at, ?)").run(new Date().toISOString(), new Date().toISOString());
    }
    // Google Drive: linked to the old install's own Google application.
    if (have.has("connections")) db.exec("UPDATE connections SET status = 'broken', error = 'Dada Page a changé d''adresse : reliez à nouveau ce compte.' WHERE provider = 'google-drive'");
    db.exec("COMMIT");
  } finally {
    db.close();
  }

  const lib = new DatabaseSync(libFile);
  try {
    if ((lib.prepare("PRAGMA integrity_check").get() as { integrity_check: string }).integrity_check !== "ok") throw new MoveError("The library's database is damaged.");
    lib.exec("PRAGMA foreign_keys = OFF; BEGIN");
    report.links += rewriteDatabase(lib, rewrite, needles);
    report.pages = rewritePages(lib, join(input.library, "data", "blobs"), rewrite, needles);
    empty(lib, ["application_sessions", "login_attempts", "content_sessions", "content_bootstraps"]);
    lib.exec("COMMIT");
  } finally {
    lib.close();
  }

  report.versions = rewriteGit(join(input.core, "git"), rewrite, needles, false);
  return report;
}

const TEXT = /^(text\/|application\/(json|javascript|xhtml\+xml|xml|manifest\+json)|image\/svg\+xml)/i;
const sha256 = (b: Uint8Array | string) => createHash("sha256").update(b).digest("hex");
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * The library keeps each file under its SHA-256, and each version under a digest of its list of files.
 * A changed file gets a new name, and its versions a new digest, computed as artifact-server does
 * (src/manifest/create-manifest.ts), so its own integrity check still passes.
 */
function rewritePages(lib: DatabaseSync, blobs: string, rewrite: (s: string) => string, needles: string[]): number {
  const rows = lib.prepare("SELECT DISTINCT sha256, media_type FROM manifest_entries").all() as { sha256: string; media_type: string }[];
  const moved = new Map<string, { sha: string; size: number }>();
  const pathOf = (sha: string) => {
    if (!/^[a-f0-9]{64}$/.test(sha)) throw new MoveError("The library names a file that cannot exist.");
    return join(blobs, sha.slice(0, 2), sha);
  };
  for (const r of rows) {
    if (!TEXT.test(r.media_type) || moved.has(r.sha256)) continue;
    const file = pathOf(r.sha256);
    if (!existsSync(file)) continue;
    const raw = readFileSync(file);
    if (!needles.some((n) => raw.includes(n))) continue;
    const before = raw.toString("utf8");
    // Not UTF-8: left as it is, its old links still go through the old address.
    if (!Buffer.from(before, "utf8").equals(raw)) continue;
    const after = rewrite(before);
    if (after === before) continue;
    const data = Buffer.from(after, "utf8");
    const sha = sha256(data);
    const dest = pathOf(sha);
    mkdirSync(join(blobs, sha.slice(0, 2)), { recursive: true, mode: 0o700 });
    if (!existsSync(dest)) writeFileSync(dest, data, { mode: 0o600 });
    moved.set(r.sha256, { sha, size: data.length });
  }
  const touched = new Set<string>();
  for (const [old, n] of moved) {
    // Only text entries: the same bytes served as something else keep their file.
    for (const e of lib.prepare("SELECT version_id, path, media_type FROM manifest_entries WHERE sha256 = ?").all(old) as { version_id: string; path: string; media_type: string }[]) {
      if (!TEXT.test(e.media_type)) continue;
      lib.prepare("UPDATE manifest_entries SET sha256 = ?, size = ? WHERE version_id = ? AND path = ?").run(n.sha, n.size, e.version_id, e.path);
      touched.add(e.version_id);
    }
  }
  for (const id of touched) {
    const v = lib.prepare("SELECT entry_path, routing_mode FROM versions WHERE id = ?").get(id) as { entry_path: string; routing_mode: string } | undefined;
    if (!v) continue;
    lib.prepare("UPDATE versions SET manifest_digest = ? WHERE id = ?").run(manifestDigest(lib, id, v), id);
  }
  return moved.size;
}

export function manifestDigest(lib: DatabaseSync, versionId: string, v: { entry_path: string; routing_mode: string }): string {
  const entries = (lib.prepare("SELECT path, size, media_type, sha256, disposition FROM manifest_entries WHERE version_id = ?").all(versionId) as { path: string; size: number; media_type: string; sha256: string; disposition: string }[])
    .map((e) => ({ disposition: e.disposition, mediaType: e.media_type, path: e.path, sha256: e.sha256, size: e.size }))
    .sort((a, b) => compare(a.path, b.path));
  return sha256(JSON.stringify({ entries, entryPath: v.entry_path, routingMode: v.routing_mode }));
}

/**
 * Versions kept with git: the current files get the new address, in one commit. Older versions stay as they were.
 * A repository's own settings can start programs, so they are written again from scratch before git runs.
 */
function rewriteGit(root: string, rewrite: (s: string) => string, needles: string[], same: boolean): number {
  if (!existsSync(root)) return 0;
  let changed = 0;
  for (const e of readdirSync(root, { withFileTypes: true })) {
    const dir = join(root, e.name);
    const git = join(dir, ".git");
    if (!e.isDirectory() || !existsSync(join(git, "HEAD"))) continue;
    writeFileSync(join(git, "config"), "[core]\n\trepositoryformatversion = 0\n\tfilemode = false\n\tbare = false\n");
    for (const f of ["config.worktree", "hooks", "info", "modules", "worktrees", "commondir", "gitdir"]) rmSync(join(git, f), { recursive: true, force: true });
    if (same) continue;
    const touched: string[] = [];
    for (const p of files(dir)) {
      if (p.startsWith(`${git}/`) || basename(p) === ".git") continue;
      const raw = readFileSync(p);
      if (!needles.some((n) => raw.includes(n))) continue;
      const before = raw.toString("utf8");
      const after = rewrite(before);
      if (after === before || !Buffer.from(before, "utf8").equals(raw)) continue;
      writeFileSync(p, after);
      touched.push(relative(dir, p));
    }
    if (!touched.length) continue;
    const run = (args: string[]) =>
      execFileSync("git", ["-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", "-c", `safe.directory=${dir}`, ...args], {
        cwd: dir,
        stdio: ["ignore", "pipe", "pipe"],
        env: {
          PATH: process.env.PATH ?? "/usr/bin:/bin",
          HOME: dir,
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_CONFIG_GLOBAL: "/dev/null",
          GIT_AUTHOR_NAME: "Dada Page",
          GIT_AUTHOR_EMAIL: "dada-page@localhost",
          GIT_COMMITTER_NAME: "Dada Page",
          GIT_COMMITTER_EMAIL: "dada-page@localhost",
        },
      });
    for (let i = 0; i < touched.length; i += 200) run(["add", "--", ...touched.slice(i, i + 200)]);
    run(["commit", "-q", "--allow-empty", "-m", "Nouvelle adresse de Dada Page"]);
    changed += touched.length;
  }
  return changed;
}
