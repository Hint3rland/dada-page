#!/usr/bin/env node
// Dada Page hosted offer: makes, unlocks, backs up and removes one install per organisation.
//
// Runs on the server itself (root, systemd: dada-provisioner.service), next to Docker and the front Caddy.
// It asks the control plane for work every few seconds (private address, shared secret), then for each
// organisation:
//   1. makes /srv/dada-orgs/<slug>/, with an encrypted folder (gocryptfs) opened with the organisation's key;
//   2. writes that organisation's settings (.env) inside the encrypted folder;
//   3. starts its own core, library, connector and Dada Write (docker compose -p org-<slug>);
//   4. adds its addresses to the front Caddy, waits until it answers, reports "ready".
// Keys are never written to disk in clear: after a restart, the provisioner asks the control plane for
// each key again and reopens each folder. Deleting an organisation removes everything, and the control
// plane then erases its key, so off-site backups can no longer be read either.
//
// No dependencies: Node 22 or newer. Settings in /etc/dada-provisioner.env (see provisioner.env.example).

import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, chownSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));

export function loadSettings(env = process.env) {
  const need = (k) => {
    const v = env[k]?.trim();
    if (!v) throw new Error(`Missing ${k} (see provisioner.env.example)`);
    return v;
  };
  return {
    controlUrl: need("CONTROL_URL").replace(/\/+$/, ""),
    secret: need("PROVISIONER_SECRET"),
    root: env.ORGS_ROOT?.trim() || "/srv/dada-orgs",
    selfhostDir: env.SELFHOST_DIR?.trim() || resolve(HERE, "../selfhost"),
    hostedDir: HERE,
    version: need("DADA_VERSION"),
    imagePrefix: env.DADA_IMAGE_PREFIX?.trim() || "ghcr.io/hint3rland/dada-pages",
    encrypt: (env.ORGS_ENCRYPT?.trim() || "gocryptfs") === "gocryptfs",
    portBase: Number(env.ORGS_PORT_BASE || 20000),
    caddyDir: env.CADDY_ORGS_DIR?.trim() || "/etc/caddy/dada-orgs",
    caddyReload: env.CADDY_RELOAD?.trim() || "systemctl reload caddy",
    pollMs: Number(env.POLL_SECONDS || 10) * 1000,
    backupRemote: env.BACKUP_RCLONE_REMOTE?.trim() || "",
    backupHour: Number(env.BACKUP_HOUR ?? 3),
    // Passed as is to every organisation (e-mail, support mailbox, AI for living pages…).
    shared: Object.fromEntries(
      ["DADA_MAIL_TRANSPORT", "DADA_MAIL_FROM", "RESEND_API_KEY", "SMTP_URL", "DADA_SUPPORT_EMAIL", "DADA_AI_API_KEY", "DADA_AI_MODEL", "DADA_AI_PER_HOUR", "DADA_REPORTS_UPSTREAM"]
        .filter((k) => env[k]?.trim())
        .map((k) => [k, env[k].trim()]),
    ),
  };
}

/** Runs a command; resolves with its output, rejects with a short message (never the input, which may hold a key). */
export function run(cmd, args, opts = {}) {
  return new Promise((ok, fail) => {
    const env = { ...process.env, ...(opts.env ?? {}) };
    // null removes a variable: the command must not see it at all.
    for (const [k, v] of Object.entries(opts.env ?? {})) if (v === null) delete env[k];
    const child = spawn(cmd, args, { env, cwd: opts.cwd, stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("error", (e) => fail(new Error(`${cmd}: ${e.message}`)));
    child.on("close", (code) => (code === 0 ? ok(out) : fail(new Error(`${cmd} ${args[0] ?? ""} failed (${code}): ${err.trim().split("\n").slice(-3).join(" ")}`))));
    if (opts.input !== undefined) child.stdin.end(opts.input);
    else child.stdin.end();
  });
}

const quote = (v) => (/^[A-Za-z0-9_@.:\/+=,-]*$/.test(v) ? v : `'${String(v).replace(/'/g, "'\\''")}'`);

export class Provisioner {
  constructor(settings, deps = {}) {
    this.s = settings;
    this.run = deps.run ?? run;
    this.fetch = deps.fetch ?? fetch;
    this.log = deps.log ?? ((...a) => console.log(new Date().toISOString(), ...a));
    this.waitHealthy = deps.waitHealthy ?? ((port) => this.#waitHealthy(port));
    this.waitPublic = deps.waitPublic ?? ((host) => this.#waitPublic(host));
    this.lastBackupDay = null;
  }

  // ---------- control plane ----------
  async #control(path, init = {}) {
    const res = await this.fetch(`${this.s.controlUrl}${path}`, {
      ...init,
      headers: { "content-type": "application/json", "x-dada-provisioner-secret": this.s.secret, ...(init.headers ?? {}) },
    });
    if (!res.ok) throw new Error(`control plane ${path}: HTTP ${res.status}`);
    return res.json();
  }
  jobs() {
    return this.#control("/id/internal/cells/jobs").then((r) => r.jobs ?? []);
  }
  report(id, status, extra = {}) {
    return this.#control(`/id/internal/cells/${encodeURIComponent(id)}/status`, { method: "POST", body: JSON.stringify({ status, ...extra }) });
  }
  key(id) {
    return this.#control(`/id/internal/cells/${encodeURIComponent(id)}/key`).then((r) => r.data_key);
  }

  // ---------- one organisation's folders ----------
  paths(slug) {
    if (!/^[a-z0-9][a-z0-9-]{1,40}$/.test(slug)) throw new Error(`bad slug ${slug}`);
    const base = join(this.s.root, slug);
    return { base, cipher: join(base, "cipher"), data: join(base, "data"), meta: join(base, "cell.json"), project: `org-${slug}` };
  }
  cells() {
    if (!existsSync(this.s.root)) return [];
    return readdirSync(this.s.root)
      .map((slug) => join(this.s.root, slug, "cell.json"))
      .filter((f) => existsSync(f))
      .map((f) => JSON.parse(readFileSync(f, "utf8")));
  }
  /** Two local ports per organisation: its Caddy (front Caddy talks to it) and its core (TLS checks, health). */
  nextPorts() {
    const used = new Set(this.cells().map((c) => c.port));
    for (let p = this.s.portBase; p < this.s.portBase + 20000; p += 2) if (!used.has(p)) return { port: p, corePort: p + 1 };
    throw new Error("no free port");
  }

  async mounted(dir) {
    try {
      await this.run("mountpoint", ["-q", dir]);
      return true;
    } catch {
      return false;
    }
  }
  /** True for a path that exists but cannot be read: a mount whose FUSE process is gone (ENOTCONN). */
  dead(dir) {
    try {
      readdirSync(dir);
      return false;
    } catch (error) {
      return error?.code === "ENOTCONN";
    }
  }
  /** True when the folder can be listed (a dead FUSE mount throws ENOTCONN). */
  readable(dir) {
    try {
      readdirSync(dir);
      return true;
    } catch {
      return false;
    }
  }
  /** Opens (and the first time makes) the organisation's encrypted folder. The key goes through stdin only. */
  async open(p, keyB64) {
    mkdirSync(p.data, { recursive: true, mode: 0o700 });
    if (!this.s.encrypt) return;
    if (await this.mounted(p.data)) return;
    mkdirSync(p.cipher, { recursive: true, mode: 0o700 });
    if (!existsSync(join(p.cipher, "gocryptfs.conf"))) await this.run("gocryptfs", ["-init", "-q", p.cipher], { input: `${keyB64}\n` });
    await this.run("gocryptfs", ["-q", "-allow_other", p.cipher, p.data], { input: `${keyB64}\n` });
  }
  async close(p) {
    if (this.s.encrypt && (await this.mounted(p.data))) await this.run("fusermount", ["-u", p.data]);
  }

  compose(p, args, env = {}) {
    // The organisation's .env says which release it runs. The provisioner's own DADA_VERSION (the release
    // for new organisations) would win over it in Docker Compose, and an update would keep old images.
    env = { DADA_VERSION: null, DADA_IMAGE_PREFIX: null, ARTIFACT_SERVER_IMAGE: null, ...env };
    const files = [join(this.s.selfhostDir, "compose.yaml"), join(this.s.selfhostDir, "compose.behind-proxy.yaml"), join(this.s.hostedDir, "compose.cell.yaml")];
    return this.run(
      "docker",
      ["compose", "-p", p.project, "--project-directory", this.s.selfhostDir, ...files.flatMap((f) => ["-f", f]), "--env-file", join(p.data, ".env"), "--profile", "agents", ...args],
      { env },
    );
  }

  envFile(job, p, ports) {
    const lib = `${this.s.imagePrefix}-library:${this.s.version}`;
    const values = {
      DADA_DOMAIN: job.app_host,
      DADA_CONTENT_DOMAIN: job.content_domain,
      DADA_OWNER_EMAIL: job.owner_email,
      DADA_INTERNAL_SECRET: randomBytes(32).toString("base64url"),
      DADA_CONTENT_TLS: "none",
      DADA_VERSION: this.s.version,
      DADA_IMAGE_PREFIX: this.s.imagePrefix,
      ARTIFACT_SERVER_IMAGE: lib,
      DADA_PROXY_PORT: String(ports.port),
      DADA_CORE_LOCAL_PORT: String(ports.corePort),
      DADA_CELL_DATA: p.data,
      DADA_CELL_ID: job.id,
      DADA_CELL_TOKEN: job.cell_token,
      DADA_SETUP_TOKEN: job.setup_token ?? "",
      DADA_HUB_URL: job.hub_url ?? this.s.controlUrl,
      DADA_ORG_NAME: job.name ?? job.slug,
      DADA_USAGE_UPSTREAM: job.usage_url,
      DADA_SUPPORT_UPSTREAM: job.support_url,
      // The operator moves organisations to new versions; each organisation does not check by itself.
      DADA_UPDATE_CHECK: "off",
      ...this.s.shared,
    };
    return `# Organisation ${job.slug}. Written by the provisioner. Holds secrets: stays inside the encrypted folder.\n${Object.entries(values)
      .map(([k, v]) => `${k}=${quote(v)}`)
      .join("\n")}\n`;
  }

  caddySite(job, port) {
    return `# Organisation ${job.slug} (provisioner)
${job.app_host}, *.${job.content_domain} {
	tls {
		on_demand
	}
	@internal path /id/internal/*
	respond @internal 404
	reverse_proxy 127.0.0.1:${port} {
		header_up X-Forwarded-Proto https
	}
}
`;
  }

  async #waitHealthy(corePort, tries = 90) {
    for (let i = 0; i < tries; i++) {
      try {
        const res = await this.fetch(`http://127.0.0.1:${corePort}/id/healthz`, { signal: AbortSignal.timeout(3000) });
        if (res.ok) return;
      } catch {
        /* not yet */
      }
      await new Promise((r) => setTimeout(r, 2000));
    }
    throw new Error("the organisation did not start in time");
  }

  /** Waits (a minute at most) until the organisation's sign-in server answers at its public address. */
  async #waitPublic(host, tries = this.s.publicTries ?? 30) {
    for (let i = 0; i < tries; i++) {
      try {
        const res = await this.fetch(`https://${host}/id/.well-known/openid-configuration`, { signal: AbortSignal.timeout(5000) });
        if (res.ok) return true;
      } catch {
        /* certificate or address not ready yet */
      }
      await new Promise((r) => setTimeout(r, 2000));
    }
    this.log(`public address of ${host} still not answering; the library may need a restart`);
    return false;
  }

  async diskBytes(p) {
    try {
      return Number((await this.run("du", ["-sb", this.s.encrypt ? p.cipher : p.data])).split(/\s/)[0]) || 0;
    } catch {
      return 0;
    }
  }

  // ---------- jobs ----------
  async create(job) {
    const p = this.paths(job.slug);
    const known = existsSync(p.meta) ? JSON.parse(readFileSync(p.meta, "utf8")) : null;
    if (known && known.id !== job.id) throw new Error(`folder ${job.slug} belongs to another organisation`);
    await this.report(job.id, "creating");
    const ports = known ? { port: known.port, corePort: known.corePort } : this.nextPorts();
    mkdirSync(p.base, { recursive: true, mode: 0o700 });
    writeFileSync(p.meta, JSON.stringify({ id: job.id, slug: job.slug, app_host: job.app_host, content_domain: job.content_domain, ...ports }, null, 2));
    await this.open(p, job.data_key);
    for (const sub of ["core", "library", "connector", "write"]) {
      mkdirSync(join(p.data, sub), { recursive: true });
      try {
        chownSync(join(p.data, sub), 1000, 1000);
      } catch {
        /* not root (tests) */
      }
    }
    if (!existsSync(join(p.data, ".env"))) writeFileSync(join(p.data, ".env"), this.envFile(job, p, ports), { mode: 0o600 });
    await this.upWithRetry(p, job.slug);
    // The web server reads these files: no secret in them, readable by all.
    mkdirSync(this.s.caddyDir, { recursive: true, mode: 0o755 });
    try {
      chmodSync(this.s.caddyDir, 0o755);
    } catch {
      /* not ours (tests) */
    }
    writeFileSync(join(this.s.caddyDir, `${job.slug}.caddy`), this.caddySite(job, ports.port), { mode: 0o644 });
    await this.run("sh", ["-c", this.s.caddyReload]);
    await this.waitHealthy(ports.corePort);
    // The library checks the sign-in server once, at start, by its public address. On a new organisation
    // that address only works once the web server above knows it: wait for it, then restart the library.
    await this.waitPublic(job.app_host);
    await this.compose(p, ["restart", "artifact-server"]).catch((e) => this.log(`restart library ${job.slug}: ${e.message}`));
    await this.report(job.id, "ready", { version: this.s.version, disk_bytes: await this.diskBytes(p) });
    this.log(`ready: ${job.slug} on 127.0.0.1:${ports.port}`);
  }

  /**
   * On a first start, a service can stop once while the others get ready (Docker restarts it).
   * Try again a few times before calling the creation failed.
   */
  async upWithRetry(p, slug, tries = 3, pause = this.s.retryPause ?? 10000) {
    for (let i = 1; ; i++) {
      try {
        return await this.compose(p, ["up", "-d"]);
      } catch (error) {
        if (i >= tries) throw error;
        this.log(`start ${slug}: try ${i} failed, again in ${Math.round(pause / 1000)} s (${error.message})`);
        await new Promise((r) => setTimeout(r, pause));
      }
    }
  }

  async remove(job) {
    const p = this.paths(job.slug);
    if (existsSync(p.meta)) {
      if (existsSync(join(p.data, ".env"))) await this.compose(p, ["down", "-v", "--remove-orphans"]).catch((e) => this.log(`down ${job.slug}: ${e.message}`));
      await this.close(p).catch((e) => this.log(`close ${job.slug}: ${e.message}`));
      rmSync(p.base, { recursive: true, force: true });
    }
    rmSync(join(this.s.caddyDir, `${job.slug}.caddy`), { force: true });
    await this.run("sh", ["-c", this.s.caddyReload]).catch(() => {});
    await this.report(job.id, "deleted");
    this.log(`deleted: ${job.slug}`);
  }

  /** After a restart: reopen each organisation's folder with its key from the control plane, then start it. */
  async unlockAll() {
    for (const c of this.cells()) {
      const p = this.paths(c.slug);
      try {
        if (!this.s.encrypt) continue;
        // A mount left behind by a stopped gocryptfs answers "transport endpoint is not connected":
        // take it down, open the folder again, and restart the containers so they see the new mount.
        // Docker keeps its own bind mount of each volume: it can be dead even when data/ looks fine.
        const volumes = ["core-data", "library-data", "connector-data", "write-data"].map((v) => `/var/lib/docker/volumes/${p.project}_${v}/_data`);
        const deadVolumes = volumes.filter((v) => this.dead(v));
        const stale = ((await this.mounted(p.data)) && !this.readable(p.data)) || deadVolumes.length > 0;
        if (stale) {
          await this.compose(p, ["down"]).catch(() => {});
          for (const v of deadVolumes) await this.run("umount", ["-l", v]).catch(() => {});
          if (!this.readable(p.data)) await this.run("fusermount", ["-uz", p.data]).catch(() => this.run("umount", ["-l", p.data]));
        }
        if (stale || !(await this.mounted(p.data))) {
          if (!(await this.mounted(p.data))) await this.open(p, await this.key(c.id));
          await this.compose(p, ["up", "-d"]);
          this.log(`${stale ? "reopened" : "unlocked"}: ${c.slug}`);
        }
      } catch (error) {
        this.log(`unlock ${c.slug}: ${error.message}`);
      }
    }
  }

  async tick() {
    for (const job of await this.jobs()) {
      try {
        if (job.action === "delete") await this.remove(job);
        else await this.create(job);
      } catch (error) {
        this.log(`${job.action} ${job.slug}: ${error.message}`);
        if (job.action === "create") await this.report(job.id, "failed", { error: error.message.slice(0, 300) }).catch(() => {});
      }
    }
  }

  /**
   * Nightly: each organisation's backup is written inside its own encrypted folder, then copied off the
   * server with rclone's encryption, using that organisation's key. Its key erased, its copies are unreadable.
   */
  async backupAll(now = new Date()) {
    for (const c of this.cells()) {
      try {
        await this.backupOne(c);
        this.log(`backup: ${c.slug}`);
      } catch (error) {
        this.log(`backup ${c.slug}: ${error.message}`);
      }
    }
    this.lastBackupDay = now.toISOString().slice(0, 10);
  }

  /** Reads an organisation's settings file (inside its encrypted folder). */
  readEnv(p) {
    return Object.fromEntries(
      readFileSync(join(p.data, ".env"), "utf8")
        .split("\n")
        .filter((l) => /^[A-Z_]+=/.test(l))
        .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1).replace(/^'|'$/g, "")]),
    );
  }

  async backupOne(c) {
    const p = this.paths(c.slug);
    const env = this.readEnv(p);
    const backups = join(p.data, "backups");
    await this.run("sh", [join(this.s.selfhostDir, "backup.sh")], {
      env: {
        ...env,
        COMPOSE_PROJECT_NAME: p.project,
        COMPOSE_FILE: [join(this.s.selfhostDir, "compose.yaml"), join(this.s.selfhostDir, "compose.behind-proxy.yaml"), join(this.s.hostedDir, "compose.cell.yaml")].join(":"),
        BACKUP_DIR: backups,
        BACKUP_ENV_FILE: join(p.data, ".env"),
        BACKUP_KEEP: "7",
        // Never let backup.sh copy the plain archive off the server: only the encrypted copy below leaves.
        BACKUP_RCLONE_REMOTE: "",
      },
    });
    if (this.s.backupRemote) {
      const key = await this.key(c.id);
      const obscured = (await this.run("rclone", ["obscure", "-"], { input: key })).trim();
      await this.run("rclone", ["copy", backups, "dadaorg:", "--include", "dada-*.tar.gz"], {
        env: {
          RCLONE_CONFIG_DADAORG_TYPE: "crypt",
          RCLONE_CONFIG_DADAORG_REMOTE: `${this.s.backupRemote.replace(/\/+$/, "")}/${c.id}`,
          RCLONE_CONFIG_DADAORG_PASSWORD: obscured,
          RCLONE_CONFIG_DADAORG_FILENAME_ENCRYPTION: "standard",
        },
      });
    }
  }

  /**
   * Moves every organisation (or the ones named) to a new release, one after the other:
   * backup, new version in its settings, pull, restart, health check. If one does not come back, it goes
   * back to its previous version and the update stops there, so a bad release touches one organisation only.
   */
  async updateAll(version, only = []) {
    if (!/^v?\d+\.\d+\.\d+([.-][A-Za-z0-9.-]+)?$/.test(version)) throw new Error(`bad version ${version}`);
    const done = [];
    for (const c of this.cells()) {
      if (only.length > 0 && !only.includes(c.slug)) continue;
      const p = this.paths(c.slug);
      const before = this.readEnv(p);
      if (before.DADA_VERSION === version) continue;
      const envPath = join(p.data, ".env");
      const saved = readFileSync(envPath, "utf8");
      try {
        await this.backupOne(c);
        writeFileSync(envPath, this.withVersion(saved, version), { mode: 0o600 });
        // Images built on this machine are not in a registry: a failed pull keeps the local ones.
        await this.compose(p, ["pull", "--quiet", "--ignore-pull-failures"]);
        await this.compose(p, ["up", "-d", "--remove-orphans"]);
        await this.waitHealthy(c.corePort);
        await this.report(c.id, "ready", { version, disk_bytes: await this.diskBytes(p) });
        done.push(c.slug);
        this.log(`updated: ${c.slug} to ${version}`);
      } catch (error) {
        this.log(`update ${c.slug}: ${error.message}; going back to ${before.DADA_VERSION}`);
        writeFileSync(envPath, saved, { mode: 0o600 });
        await this.compose(p, ["up", "-d", "--remove-orphans"]).catch(() => {});
        await this.waitHealthy(c.corePort).catch(() => {});
        throw new Error(`stopped at ${c.slug} (back on ${before.DADA_VERSION}); updated before it: ${done.join(", ") || "none"}`);
      }
    }
    return done;
  }

  withVersion(text, version) {
    const lib = `${this.s.imagePrefix}-library:${version}`;
    return text
      .split("\n")
      .map((l) => (l.startsWith("DADA_VERSION=") ? `DADA_VERSION=${quote(version)}` : l.startsWith("ARTIFACT_SERVER_IMAGE=") ? `ARTIFACT_SERVER_IMAGE=${quote(lib)}` : l))
      .join("\n");
  }

  async loop() {
    await this.unlockAll();
    for (;;) {
      try {
        await this.tick();
        const now = new Date();
        if (now.getHours() === this.s.backupHour && this.lastBackupDay !== now.toISOString().slice(0, 10)) await this.backupAll(now);
      } catch (error) {
        this.log(`tick: ${error.message}`);
      }
      await new Promise((r) => setTimeout(r, this.s.pollMs));
    }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const p = new Provisioner(loadSettings());
  const cmd = process.argv[2] ?? "run";
  if (cmd === "run") await p.loop();
  else if (cmd === "once") await p.tick();
  else if (cmd === "backup") await p.backupAll();
  else if (cmd === "unlock") await p.unlockAll();
  else if (cmd === "update" && process.argv[3]) {
    const done = await p.updateAll(process.argv[3], process.argv.slice(4));
    console.log(done.length ? `updated: ${done.join(", ")}` : "nothing to update");
  } else {
    console.error("usage: provisioner.mjs [run|once|backup|unlock|update <version> [slug…]]");
    process.exit(2);
  }
}
