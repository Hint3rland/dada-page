// Run with: node --test deploy/hosted/test
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Provisioner } from "../provisioner.mjs";

/** A fake control plane and a fake shell: records every command, never runs one. */
function setup({ encrypt = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), "dada-orgs-"));
  const caddyDir = mkdtempSync(join(tmpdir(), "dada-caddy-"));
  const key = Buffer.alloc(32, 7).toString("base64");
  const job = {
    id: "cell_0123456789abcdef",
    action: "create",
    slug: "studio-nord",
    name: "Studio Nord",
    app_host: "studio-nord.dadapage.test",
    content_domain: "studio-nord.dadapage-content.test",
    owner_email: "ana@example.com",
    data_key: key,
    cell_token: "dct_token",
    setup_token: "setup123",
    hub_url: "https://control.test",
    usage_url: "https://control.test/id/cells/usage",
    support_url: "https://control.test/id/cells/support",
  };
  const reports = [];
  let jobs = [job];
  const commands = [];
  const mounted = new Set();
  let upFailures = 0;
  const fakeRun = async (cmd, args, opts = {}) => {
    commands.push({ cmd, args, input: opts.input, env: opts.env });
    if (cmd === "docker" && args.at(-2) === "up" && args.at(-1) === "-d" && upFailures > 0) {
      upFailures--;
      throw new Error("docker compose failed (1): library exited");
    }
    if (cmd === "mountpoint") {
      if (!mounted.has(args[1])) throw new Error("not a mountpoint");
      return "";
    }
    if (cmd === "gocryptfs" && args[0] === "-init") writeFileSync(join(args.at(-1), "gocryptfs.conf"), "{}");
    if (cmd === "gocryptfs" && args[0] !== "-init") mounted.add(args.at(-1));
    if (cmd === "fusermount") mounted.delete(args.at(-1));
    if (cmd === "du") return "4096\t/x\n";
    if (cmd === "rclone" && args[0] === "obscure") return "obscured\n";
    return "";
  };
  const fakeFetch = async (url, init = {}) => {
    const path = new URL(url).pathname;
    assert.equal(new Headers(init.headers).get("x-dada-provisioner-secret"), "prov");
    if (path === "/id/internal/cells/jobs") return Response.json({ jobs });
    if (path.endsWith("/key")) return Response.json({ data_key: key });
    if (path.endsWith("/status")) {
      reports.push(JSON.parse(init.body));
      return Response.json({ ok: true });
    }
    return new Response("no", { status: 404 });
  };
  const p = new Provisioner(
    {
      controlUrl: "https://control.test",
      secret: "prov",
      root,
      selfhostDir: "/repo/deploy/selfhost",
      hostedDir: "/repo/deploy/hosted",
      version: "v1.2.0",
      imagePrefix: "ghcr.io/example/dada-pages",
      encrypt,
      portBase: 20000,
      caddyDir,
      caddyReload: "true",
      pollMs: 10,
      retryPause: 1,
      backupRemote: "s3:dada-backups",
      backupHour: 3,
      shared: { DADA_MAIL_TRANSPORT: "resend", RESEND_API_KEY: "re_test" },
    },
    { run: fakeRun, fetch: fakeFetch, log: () => {}, waitHealthy: async () => {}, waitPublic: async () => true },
  );
  return { p, job, key, root, caddyDir, commands, reports, mounted, setJobs: (j) => (jobs = j), failUp: (n) => (upFailures = n) };
}

test("creates an organisation in its own encrypted folder, then reports ready", async () => {
  const t = setup();
  await t.p.tick();
  assert.deepEqual(t.reports.map((r) => r.status), ["creating", "ready"]);
  assert.equal(t.reports[1].version, "v1.2.0");

  // The key only ever goes through stdin, never in arguments.
  const crypt = t.commands.filter((c) => c.cmd === "gocryptfs");
  assert.equal(crypt.length, 2);
  assert.deepEqual(crypt[0].args.slice(0, 2), ["-init", "-q"]);
  for (const c of crypt) {
    assert.equal(c.input, `${t.key}\n`);
    assert.ok(!c.args.join(" ").includes(t.key));
  }
  for (const c of t.commands) assert.ok(!c.args.join(" ").includes(t.key));

  const data = join(t.root, "studio-nord", "data");
  const env = readFileSync(join(data, ".env"), "utf8");
  assert.match(env, /^DADA_DOMAIN=studio-nord\.dadapage\.test$/m);
  assert.match(env, /^DADA_CONTENT_DOMAIN=studio-nord\.dadapage-content\.test$/m);
  assert.match(env, /^DADA_PROXY_PORT=20000$/m);
  assert.match(env, /^DADA_CORE_LOCAL_PORT=20001$/m);
  assert.match(env, /^DADA_SETUP_TOKEN=setup123$/m);
  assert.match(env, /^ARTIFACT_SERVER_IMAGE=ghcr\.io\/example\/dada-pages-library:v1\.2\.0$/m);
  assert.match(env, /^RESEND_API_KEY=re_test$/m);
  assert.match(env, /^DADA_HUB_URL=https:\/\/control\.test$/m);
  assert.match(env, /^DADA_ORG_NAME='Studio Nord'$/m);
  // The key is not in the settings: only the control plane holds it.
  assert.ok(!env.includes(t.key));
  // Nothing secret outside the encrypted folder.
  const meta = readFileSync(join(t.root, "studio-nord", "cell.json"), "utf8");
  assert.ok(!meta.includes("dct_token") && !meta.includes(t.key));

  const up = t.commands.find((c) => c.cmd === "docker");
  assert.deepEqual(up.args.slice(0, 3), ["compose", "-p", "org-studio-nord"]);
  assert.ok(up.args.includes("/repo/deploy/hosted/compose.cell.yaml"));
  assert.deepEqual(up.args.slice(-2), ["up", "-d"]);

  const site = readFileSync(join(t.caddyDir, "studio-nord.caddy"), "utf8");
  assert.match(site, /studio-nord\.dadapage\.test, \*\.studio-nord\.dadapage-content\.test/);
  assert.match(site, /reverse_proxy 127\.0\.0\.1:20000/);
  assert.match(site, /respond @internal 404/);
});

test("a second organisation gets the next ports; a failure is reported", async () => {
  const t = setup();
  await t.p.tick();
  t.setJobs([{ ...t.job, id: "cell_fedcba9876543210", slug: "atelier-sud", app_host: "atelier-sud.dadapage.test", content_domain: "atelier-sud.dadapage-content.test" }]);
  await t.p.tick();
  assert.match(readFileSync(join(t.root, "atelier-sud", "data", ".env"), "utf8"), /^DADA_PROXY_PORT=20002$/m);

  // Same slug, another organisation: refused, reported as failed.
  t.setJobs([{ ...t.job, id: "cell_0000000000000000" }]);
  await t.p.tick();
  assert.equal(t.reports.at(-1).status, "failed");
  assert.match(t.reports.at(-1).error, /another organisation/);
});

test("after a restart, reopens each folder with the key from the control plane", async () => {
  const t = setup();
  await t.p.tick();
  t.mounted.clear();
  t.commands.length = 0;
  await t.p.unlockAll();
  const mount = t.commands.find((c) => c.cmd === "gocryptfs");
  assert.ok(mount && mount.args[0] === "-q" && mount.input === `${t.key}\n`);
  assert.ok(t.commands.some((c) => c.cmd === "docker" && c.args.at(-1) === "-d"));
});

test("backs up each organisation inside its folder, then off the server encrypted with its key", async () => {
  const t = setup();
  await t.p.tick();
  t.commands.length = 0;
  await t.p.backupAll(new Date("2026-12-20T03:30:00Z"));
  const backup = t.commands.find((c) => c.cmd === "sh");
  assert.equal(backup.args[0], "/repo/deploy/selfhost/backup.sh");
  assert.equal(backup.env.COMPOSE_PROJECT_NAME, "org-studio-nord");
  assert.equal(backup.env.BACKUP_DIR, join(t.root, "studio-nord", "data", "backups"));
  // The plain archive never leaves the server: backup.sh gets no remote of its own.
  assert.equal(backup.env.BACKUP_RCLONE_REMOTE, "");
  const obscure = t.commands.find((c) => c.cmd === "rclone" && c.args[0] === "obscure");
  assert.equal(obscure.input, t.key);
  const copy = t.commands.find((c) => c.cmd === "rclone" && c.args[0] === "copy");
  assert.equal(copy.env.RCLONE_CONFIG_DADAORG_TYPE, "crypt");
  assert.equal(copy.env.RCLONE_CONFIG_DADAORG_PASSWORD, "obscured");
  assert.equal(copy.env.RCLONE_CONFIG_DADAORG_REMOTE, "s3:dada-backups/cell_0123456789abcdef");
});

test("deleting removes the install, its folder and its address", async () => {
  const t = setup();
  await t.p.tick();
  t.setJobs([{ id: t.job.id, action: "delete", slug: "studio-nord" }]);
  await t.p.tick();
  assert.equal(t.reports.at(-1).status, "deleted");
  assert.ok(t.commands.some((c) => c.cmd === "docker" && c.args.includes("down") && c.args.includes("-v")));
  assert.ok(t.commands.some((c) => c.cmd === "fusermount"));
  assert.ok(!existsSync(join(t.root, "studio-nord")));
  assert.ok(!existsSync(join(t.caddyDir, "studio-nord.caddy")));
});

test("refuses odd folder names", () => {
  const t = setup();
  assert.throws(() => t.p.paths("../etc"));
});

test("moves every organisation to a new release, backup first, and reports the version", async () => {
  const t = setup();
  await t.p.tick();
  t.setJobs([{ ...t.job, id: "cell_bbbbbbbbbbbbbbbb", slug: "atelier-sud", app_host: "atelier-sud.dadapage.test" }]);
  await t.p.tick();
  t.commands.length = 0;
  t.reports.length = 0;
  const done = await t.p.updateAll("v1.3.0");
  assert.deepEqual(done.sort(), ["atelier-sud", "studio-nord"]);
  const env = readFileSync(join(t.root, "studio-nord", "data", ".env"), "utf8");
  assert.match(env, /^DADA_VERSION=v1\.3\.0$/m);
  assert.match(env, /^ARTIFACT_SERVER_IMAGE=ghcr\.io\/example\/dada-pages-library:v1\.3\.0$/m);
  assert.match(env, /^DADA_INTERNAL_SECRET=/m, "the rest of the settings stays");
  const order = t.commands.filter((c) => c.cmd === "sh" || c.cmd === "docker").map((c) => (c.cmd === "sh" ? "backup" : c.args.slice(c.args.indexOf("agents") + 1)[0]));
  assert.deepEqual(order.slice(0, 3), ["backup", "pull", "up"]);
  assert.ok(t.reports.every((r) => r.status === "ready" && r.version === "v1.3.0"));
  assert.deepEqual(await t.p.updateAll("v1.3.0"), [], "already there: nothing to do");
});

test("an organisation that does not come back goes back to its version, and the update stops", async () => {
  const t = setup();
  await t.p.tick();
  t.setJobs([{ ...t.job, id: "cell_bbbbbbbbbbbbbbbb", slug: "atelier-sud", app_host: "atelier-sud.dadapage.test" }]);
  await t.p.tick();
  let calls = 0;
  t.p.waitHealthy = async () => {
    calls += 1;
    if (calls === 1) throw new Error("did not start");
  };
  await assert.rejects(t.p.updateAll("v9.9.9"), /stopped at .*back on v1\.2\.0/);
  const versions = ["studio-nord", "atelier-sud"].map((s) => readFileSync(join(t.root, s, "data", ".env"), "utf8").match(/^DADA_VERSION=(.*)$/m)[1]);
  assert.deepEqual(versions, ["v1.2.0", "v1.2.0"], "the failed one is back, the next one was not touched");
  await assert.rejects(t.p.updateAll("latest; rm -rf /"), /bad version/);
});

test("a service that stops once on first start is started again, then the organisation is ready", async () => {
  const t = setup();
  t.failUp(1);
  await t.p.tick();
  assert.deepEqual(t.reports.map((r) => r.status), ["creating", "ready"]);
});

test("after three failed starts, the creation is reported failed", async () => {
  const t = setup();
  t.failUp(5);
  await t.p.tick();
  assert.deepEqual(t.reports.map((r) => r.status), ["creating", "failed"]);
  assert.match(t.reports[1].error, /library exited/);
});
