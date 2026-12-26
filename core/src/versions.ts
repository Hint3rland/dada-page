import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, normalize, sep } from "node:path";
import { promisify } from "node:util";
import express, { type Express, type Request, type Response } from "express";
import type { Agent, Role, User } from "./db.ts";
import type { Library } from "./library.ts";
import { tr } from "./lang/index.ts";

const run = promisify(execFile);

/**
 * Versions kept with git, the open source tool behind GitHub: one repository per team on this server.
 * Each page, deck or document is a file; each save is a commit whose author is the person and whose
 * message names the agent that acted for them ("Agent: agt_… (Claude)"). Nothing leaves the server.
 */
export interface VersionInput {
  workspaceId: string;
  /** e.g. "page", "deck", "write" */
  kind: string;
  /** The page, deck or document id. */
  ref: string;
  title: string;
  content: string;
  /** File name inside the item's folder (index.html, deck.json…). */
  file: string;
  person: Pick<User, "id" | "name" | "email">;
  agent?: Pick<Agent, "id" | "name"> | null;
  extraTrailers?: string[];
  /** Fold into the last commit when it is on the same item, by the same person and agent, this recent. */
  coalesceMinutes?: number;
}

export interface Version {
  sha: string;
  date: string;
  message: string;
  person: { name: string; email: string };
  agent: { id: string; name: string } | null;
  /** What the person asked for in their agent's chat, in their words. */
  asked: string | null;
  /** The version this one took back. */
  undoes: string | null;
}

const SAFE = /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,119}$/;

export class VersionStore {
  private readonly root: string;
  /** One write at a time per team: git keeps a lock file. */
  private queues = new Map<string, Promise<unknown>>();
  /** Called after each saved version (the media library reads the new content). */
  private listeners: ((input: VersionInput) => void)[] = [];

  onRecord(fn: (input: VersionInput) => void): void {
    this.listeners.push(fn);
  }

  constructor(dataDir: string) {
    this.root = dataDir === ":memory:" ? mkdtempSync(join(tmpdir(), "dada-git-")) : join(dataDir, "git");
    mkdirSync(this.root, { recursive: true });
  }

  private repo(workspaceId: string): string {
    if (!SAFE.test(workspaceId)) throw new Error("bad team id");
    return join(this.root, workspaceId);
  }

  private git(cwd: string, args: string[], env: Record<string, string> = {}) {
    return run("git", ["-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", ...args], {
      cwd,
      env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: cwd, GIT_CONFIG_NOSYSTEM: "1", ...env },
      maxBuffer: 32 * 1024 * 1024,
    });
  }

  private async ensure(workspaceId: string): Promise<string> {
    const dir = this.repo(workspaceId);
    if (!existsSync(join(dir, ".git"))) {
      mkdirSync(dir, { recursive: true });
      await this.git(dir, ["init", "-q", "-b", "main"]);
    }
    return dir;
  }

  private serial<T>(workspaceId: string, job: () => Promise<T>): Promise<T> {
    const prev = this.queues.get(workspaceId) ?? Promise.resolve();
    const next = prev.catch(() => undefined).then(job);
    this.queues.set(workspaceId, next);
    return next;
  }

  static pathFor(kind: string, ref: string, file: string): string {
    if (!SAFE.test(kind) || !SAFE.test(ref) || !SAFE.test(file) || file.startsWith(".")) throw new Error("bad path");
    const p = normalize(join(`${kind}s`, ref, file));
    if (p.startsWith("..") || p.split(sep).includes("..")) throw new Error("bad path");
    return p;
  }

  /** Saves a version. Returns null when nothing changed since the last one. */
  record(input: VersionInput): Promise<Version | null> {
    return this.save(input).then((v) => {
      if (v) for (const fn of this.listeners) {
        try {
          fn(input);
        } catch {
          // A listener never breaks a save.
        }
      }
      return v;
    });
  }

  private save(input: VersionInput): Promise<Version | null> {
    return this.serial(input.workspaceId, async () => {
      const dir = await this.ensure(input.workspaceId);
      const rel = VersionStore.pathFor(input.kind, input.ref, input.file);
      mkdirSync(dirname(join(dir, rel)), { recursive: true });
      writeFileSync(join(dir, rel), input.content);
      await this.git(dir, ["add", "--", rel]);
      const { stdout: staged } = await this.git(dir, ["diff", "--cached", "--name-only"]);
      if (!staged.trim()) return null;
      const subject = `${input.title.replace(/\s+/g, " ").trim().slice(0, 120) || input.ref}`;
      const trailers = [
        input.agent ? `Agent: ${input.agent.id} (${input.agent.name.replace(/[()\n]/g, "")})` : null,
        `Dada-Item: ${input.kind}/${input.ref}`,
        ...(input.extraTrailers ?? []),
      ].filter(Boolean);
      const message = `${subject}\n\n${trailers.join("\n")}\n`;
      const who = { name: input.person.name || input.person.email, email: input.person.email };
      let amend = false;
      if (input.coalesceMinutes) {
        const { stdout: last } = await this.git(dir, ["log", "-1", "--format=%ae%x1f%cI%x1f%(trailers:key=Agent,valueonly)%x1f%(trailers:key=Dada-Item,valueonly)%x1f%(trailers:key=Proposal,valueonly)"]).catch(() => ({ stdout: "" }));
        const [email, at, agentT, item, proposal] = last.trim().split("\x1f");
        amend =
          email === who.email &&
          (item ?? "").trim() === `${input.kind}/${input.ref}` &&
          !(proposal ?? "").trim() &&
          ((agentT ?? "").trim().split(" ")[0] || null) === (input.agent?.id ?? null) &&
          Date.now() - Date.parse(at ?? "") < input.coalesceMinutes * 60_000;
      }
      await this.git(dir, ["commit", "-q", ...(amend ? ["--amend"] : []), "-m", message], {
        GIT_AUTHOR_NAME: who.name,
        GIT_AUTHOR_EMAIL: who.email,
        GIT_COMMITTER_NAME: input.agent ? input.agent.name : who.name,
        GIT_COMMITTER_EMAIL: input.agent ? `${input.agent.id}@agents.dada` : who.email,
      });
      return (await this.history(input.workspaceId, input.kind, input.ref, 1))[0] ?? null;
    });
  }

  /** Newest first. */
  async history(workspaceId: string, kind: string, ref: string, limit = 50): Promise<Version[]> {
    const dir = this.repo(workspaceId);
    if (!existsSync(join(dir, ".git"))) return [];
    const path = join(`${kind}s`, ref);
    if (!SAFE.test(kind) || !SAFE.test(ref)) throw new Error("bad path");
    const { stdout } = await this.git(dir, [
      "log",
      `-n${Math.min(Math.max(limit, 1), 500)}`,
      "--format=%H%x1f%aI%x1f%an%x1f%ae%x1f%s%x1f%(trailers:key=Agent,valueonly,separator=%x2c)%x1f%(trailers:key=Asked-in-chat,valueonly,separator=%x2c)%x1f%(trailers:key=Undo-of,valueonly,separator=%x2c)%x1e",
      "--",
      path,
    ]).catch(() => ({ stdout: "" }));
    return stdout
      .split("\x1e")
      .map((r) => r.trim())
      .filter(Boolean)
      .map((r) => {
        const [sha, date, name, email, message, agentRaw, asked, undoes] = r.split("\x1f");
        const m = /^(agt_[0-9a-f]+)\s*\((.*)\)\s*$/.exec((agentRaw ?? "").trim());
        return { sha: sha!, date: date!, message: message!, person: { name: name!, email: email! }, agent: m ? { id: m[1]!, name: m[2]! } : null, asked: asked?.trim() || null, undoes: undoes?.trim() || null };
      });
  }

  /** The tip of main, or null in an empty repository. */
  async head(workspaceId: string, branch = "main"): Promise<string | null> {
    const dir = await this.ensure(workspaceId);
    try {
      return (await this.git(dir, ["rev-parse", "-q", "--verify", `refs/heads/${branch}`])).stdout.trim() || null;
    } catch {
      return null;
    }
  }

  /** The last commit on main that touched one item, or null. */
  async lastTouch(workspaceId: string, kind: string, ref: string): Promise<string | null> {
    return (await this.history(workspaceId, kind, ref, 1))[0]?.sha ?? null;
  }

  /**
   * A proposal: a commit on its own branch (prop/<id>), made without touching main or the work tree.
   * A second call on the same branch adds a commit on top (the agent revised its proposal).
   */
  propose(input: VersionInput & { branch: string; extraTrailers?: string[] }): Promise<string> {
    if (!/^prop\/[A-Za-z0-9_-]{1,80}$/.test(input.branch)) return Promise.reject(new Error("bad path"));
    return this.serial(input.workspaceId, async () => {
      const dir = await this.ensure(input.workspaceId);
      const rel = VersionStore.pathFor(input.kind, input.ref, input.file).split(sep).join("/");
      const tip = (await this.head(input.workspaceId, input.branch)) ?? (await this.head(input.workspaceId));
      const index = join(dir, ".git", `index-${input.branch.replace(/\//g, "-")}`);
      const env = { GIT_INDEX_FILE: index };
      if (tip) await this.git(dir, ["read-tree", tip], env);
      else await this.git(dir, ["read-tree", "--empty"], env);
      const blob = await this.gitInput(dir, ["hash-object", "-w", "--stdin"], input.content);
      await this.git(dir, ["update-index", "--add", "--cacheinfo", `100644,${blob},${rel}`], env);
      const tree = (await this.git(dir, ["write-tree"], env)).stdout.trim();
      const who = { name: input.person.name || input.person.email, email: input.person.email };
      const trailers = [
        input.agent ? `Agent: ${input.agent.id} (${input.agent.name.replace(/[()\n]/g, "")})` : null,
        `Dada-Item: ${input.kind}/${input.ref}`,
        ...(input.extraTrailers ?? []),
      ].filter(Boolean);
      const message = `${input.title.replace(/\s+/g, " ").trim().slice(0, 120) || input.ref}\n\n${trailers.join("\n")}\n`;
      const commit = await this.gitInput(dir, ["commit-tree", tree, ...(tip ? ["-p", tip] : []), "-F", "-"], message, {
        GIT_AUTHOR_NAME: who.name,
        GIT_AUTHOR_EMAIL: who.email,
        GIT_COMMITTER_NAME: input.agent ? input.agent.name : who.name,
        GIT_COMMITTER_EMAIL: input.agent ? `${input.agent.id}@agents.dada` : who.email,
      });
      await this.git(dir, ["update-ref", `refs/heads/${input.branch}`, commit]);
      return commit;
    });
  }

  /** A file as it stands on a branch or at a commit; null when absent. */
  async readAt(workspaceId: string, kind: string, ref: string, file: string, rev: string): Promise<string | null> {
    if (!/^(main|prop\/[A-Za-z0-9_-]{1,80}|[0-9a-f]{7,40})$/.test(rev)) return null;
    const dir = await this.ensure(workspaceId);
    try {
      return (await this.git(dir, ["show", `${rev}:${VersionStore.pathFor(kind, ref, file).split(sep).join("/")}`])).stdout;
    } catch {
      return null;
    }
  }

  /** Removes a proposal's branch (after it was pushed or refused). Its commits stay reachable from main when pushed. */
  async dropBranch(workspaceId: string, branch: string): Promise<void> {
    if (!/^prop\/[A-Za-z0-9_-]{1,80}$/.test(branch)) return;
    const dir = await this.ensure(workspaceId);
    await this.git(dir, ["update-ref", "-d", `refs/heads/${branch}`]).catch(() => undefined);
  }

  private gitInput(cwd: string, args: string[], input: string, env: Record<string, string> = {}): Promise<string> {
    return new Promise((resolve, reject) => {
      const child = execFile(
        "git",
        ["-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", ...args],
        { cwd, env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: cwd, GIT_CONFIG_NOSYSTEM: "1", ...env }, maxBuffer: 32 * 1024 * 1024 },
        (error, stdout) => (error ? reject(error) : resolve(String(stdout).trim())),
      );
      child.stdin!.end(input);
    });
  }

  /** The content of one file at one version. */
  async read(workspaceId: string, kind: string, ref: string, file: string, sha: string): Promise<string | null> {
    if (!/^[0-9a-f]{7,40}$/.test(sha)) return null;
    const dir = this.repo(workspaceId);
    try {
      const { stdout } = await this.git(dir, ["show", `${sha}:${VersionStore.pathFor(kind, ref, file).split(sep).join("/")}`]);
      return stdout;
    } catch {
      return null;
    }
  }
}

export interface VersionDeps {
  versions: VersionStore;
  library: Library;
  /** Person, team and acting agent behind a bearer token, an internal call or a browser session. */
  actor: (req: Request) => Promise<{ user: User; workspaceId: string; role: Role; agent: Agent | null } | null>;
}

const kinds = new Set(["page", "deck", "write", "sheet"]);

export function mountVersions(app: Express, deps: VersionDeps): void {
  const json = express.json({ limit: "12mb" });
  const who = async (req: Request, res: Response) => {
    const a = await deps.actor(req);
    if (!a) res.status(401).json({ error: "Sign in first." });
    return a;
  };

  const rightsOn = (a: { user: User; workspaceId: string; role: Role }, ref: string) =>
    deps.library.rightsOn({ userId: a.user.id, workspaceId: a.workspaceId, role: a.role }, ref);

  /** Save a version: { kind, ref, title, file?, content }. */
  app.post("/id/api/versions", json, async (req, res, next) => {
    try {
      const a = await who(req, res);
      if (!a) return;
      const b = (req.body ?? {}) as Record<string, unknown>;
      const kind = String(b.kind ?? "");
      if (!kinds.has(kind) || typeof b.content !== "string" || !b.ref) return res.status(400).json({ error: "Send kind, ref and content." });
      // The history follows the page's project. A first version comes just before the page is filed: nothing to protect yet.
      const { filed, rights } = rightsOn(a, String(b.ref));
      if (!rights.has("edit") && (filed || (await deps.versions.lastTouch(a.workspaceId, kind, String(b.ref))))) {
        return rights.has("view") ? res.status(403).json({ error: "Your role in this project lets you read and comment, not change things." }) : res.status(404).json({ error: "No such item." });
      }
      // Agents never change a published item directly: they propose, a person confirms, then the agent pushes.
      // (Write is edited live, together: its own suggestion mode plays that role there.)
      if (a.agent && kind !== "write" && (await deps.versions.lastTouch(a.workspaceId, kind, String(b.ref)))) {
        return res.status(409).json({ error: "This item already has a published version: agents send a proposal (POST /id/api/proposals)." });
      }
      const v = await deps.versions.record({
        workspaceId: a.workspaceId,
        kind,
        ref: String(b.ref),
        title: String(b.title ?? ""),
        file: String(b.file ?? (kind === "deck" ? "deck.json" : kind === "write" ? "doc.md" : "index.html")),
        // A writing session makes many small edits: one version per author every 10 minutes.
        coalesceMinutes: kind === "write" ? 10 : 0,
        content: b.content,
        person: a.user,
        agent: a.agent,
      });
      res.status(v ? 201 : 200).json({ version: v, unchanged: !v });
    } catch (error) {
      if (error instanceof Error && /bad (path|team)/.test(error.message)) return res.status(400).json({ error: error.message });
      next(error);
    }
  });

  /** History of one item, newest first: who, for whom, when. */
  app.get("/id/api/versions/:kind/:ref", async (req, res, next) => {
    try {
      const a = await who(req, res);
      if (!a) return;
      const kind = String(req.params.kind);
      if (!kinds.has(kind) && kind !== "board") return res.status(404).json({ error: "No such item." });
      if (!rightsOn(a, String(req.params.ref)).rights.has("view")) return res.status(404).json({ error: "No such item." });
      const list = await deps.versions.history(a.workspaceId, String(req.params.kind), String(req.params.ref), Number(req.query.limit ?? 50));
      res.json({
        versions: list.map((v) => ({ ...v, label: v.agent ? tr`${v.agent.name} · pour ${v.person.name}` : v.person.name })),
      });
    } catch (error) {
      if (error instanceof Error && /bad (path|team)/.test(error.message)) return res.status(400).json({ error: error.message });
      next(error);
    }
  });
}
