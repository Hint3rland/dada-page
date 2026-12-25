import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.ts";
import type { CloudJobs } from "../src/cloud-jobs.ts";
import { loadConfig } from "../src/config.ts";
import { Store } from "../src/db.ts";
import { decryptBackup, encryptedSource, toRemove } from "../src/install-backup.ts";
import type { Drive } from "../src/drive.ts";
import { fakeGoogle } from "./fake-google.ts";

const whole = async (path: string, key: Buffer, piece: number) => {
  const src = await encryptedSource(path, key);
  const parts: Uint8Array[] = [];
  for (let at = 0; at < src.size; at += piece) parts.push(await src.read(at, Math.min(piece, src.size - at)));
  return Buffer.concat(parts);
};

describe("install backup: encryption and what is kept", () => {
  const dir = mkdtempSync(join(tmpdir(), "dada-ib-"));

  it("encrypts in pieces of any size, and only the right key opens it", async () => {
    const plain = randomBytes(3 * 1024 * 1024 + 77);
    const path = join(dir, "dada-20261221-0330.tar.gz");
    writeFileSync(path, plain);
    const key = randomBytes(32);
    // Odd piece sizes cross the header, the counter blocks and the tag.
    for (const piece of [1_000_003, 4 * 1024 * 1024]) {
      const enc = await whole(path, key, piece);
      expect(enc.length).toBe(plain.length + 24 + 32);
      expect(enc.subarray(0, 8).toString()).toBe("DADAENC1");
      expect(enc.includes(plain.subarray(1000, 1064))).toBe(false);
      expect(decryptBackup(enc, key).equals(plain)).toBe(true);
    }
    const small = join(dir, "small.tar.gz");
    writeFileSync(small, plain.subarray(0, 5000));
    expect(decryptBackup(await whole(small, key, 17), key).equals(plain.subarray(0, 5000))).toBe(true);
    const enc = await whole(path, key, 1 << 20);
    expect(() => decryptBackup(enc, randomBytes(32))).toThrow(/incorrecte/);
    enc[5000] ^= 1;
    expect(() => decryptBackup(enc, key)).toThrow(/incorrecte/);
  });

  it("opens with openssl alone (decrypt-backup.sh)", async () => {
    const plain = randomBytes(200_000);
    const path = join(dir, "dada-20261220-0330.tar.gz");
    writeFileSync(path, plain);
    const key = randomBytes(32);
    writeFileSync(`${path}.dadaenc`, await whole(path, key, 65_536));
    const script = resolve(__dirname, "../../deploy/selfhost/decrypt-backup.sh");
    const out = join(dir, "opened.tar.gz");
    execFileSync("sh", [script, `${path}.dadaenc`, out], { env: { ...process.env, DADA_BACKUP_KEY: key.toString("hex") }, stdio: "pipe" });
    expect(readFileSync(out).equals(plain)).toBe(true);
    expect(() => execFileSync("sh", [script, `${path}.dadaenc`, out], { env: { ...process.env, DADA_BACKUP_KEY: randomBytes(32).toString("hex") }, stdio: "pipe" })).toThrow();
  });

  it("keeps the newest ones, and the first of each month for a year", () => {
    const f = (d: string) => ({ id: d, name: `dada-${d}-0330.tar.gz.dadaenc` });
    const files = ["20261001", "20261015", "20261101", "20261102", "20261201", "20261218", "20261219", "20261220", "20261221"].map(f);
    expect(toRemove(files, 3).sort()).toEqual(["20261015", "20261102", "20261218"]);
    expect(toRemove([{ id: "x", name: "notes.txt" }], 3)).toEqual([]);
  });
});

describe("install backup: an admin turns it on, it goes to their Drive", () => {
  const prev = { jobs: process.env.DADA_CLOUD_JOBS, index: process.env.DADA_MEDIA_INDEX, dir: process.env.DADA_INSTALL_BACKUPS };
  const backups = mkdtempSync(join(tmpdir(), "dada-backups-"));
  const config = loadConfig({ DADA_PUBLIC_URL: "http://localhost:4997", DADA_DATA_DIR: ":memory:", DADA_INTERNAL_SECRET: "s3cret" });
  const store = new Store(":memory:");
  let g: Awaited<ReturnType<typeof fakeGoogle>>;
  let base = "";
  let close: () => void;
  let jobs: CloudJobs;
  let camille = "";
  let sam = "";

  beforeAll(async () => {
    process.env.DADA_CLOUD_JOBS = "off";
    process.env.DADA_MEDIA_INDEX = "off";
    process.env.DADA_INSTALL_BACKUPS = backups;
    g = await fakeGoogle();
    const ws = store.createWorkspace("Studio", "selfhost");
    const owner = store.createUser("camille@example.com", "Camille", "owner-password");
    const member = store.createUser("sam@example.com", "Sam", "member-password");
    store.addMember(ws.id, owner.id, "owner");
    store.addMember(ws.id, member.id, "member");
    camille = `dada_session=${store.createSession(owner.id)}`;
    sam = `dada_session=${store.createSession(member.id)}`;
    const made = await createApp(config, store, { driveApp: { clientId: "cid", clientSecret: "csecret", apiKey: "key", appId: "123" }, googleUrls: g.urls });
    jobs = made.cloudJobs!;
    const server = made.app.listen(0);
    await new Promise((r) => server.once("listening", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    close = () => server.close();
  });
  afterAll(() => {
    close();
    g.close();
    process.env.DADA_CLOUD_JOBS = prev.jobs;
    process.env.DADA_MEDIA_INDEX = prev.index;
    process.env.DADA_INSTALL_BACKUPS = prev.dir;
  });

  const get = (path: string, cookie = camille) => fetch(`${base}${path}`, { headers: { cookie }, redirect: "manual" });
  const post = (path: string, form: Record<string, string>, cookie = camille) =>
    fetch(`${base}${path}`, { method: "POST", redirect: "manual", headers: { cookie, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(form) });
  const old = (path: string) => utimesSync(path, new Date(Date.now() - 3600_000), new Date(Date.now() - 3600_000));

  it("link, tick, done; the copy on the Drive is encrypted and opens with the recovery key", async () => {
    // Before a Drive is linked, the card says to link one.
    expect(await (await get("/id/connections")).text()).toContain("Reliez d'abord Google Drive");
    // A member does not see it at all.
    expect(await (await get("/id/connections", sam)).text()).not.toContain("Sauvegarde complète");

    const state = new URL((await post("/id/connections/google-drive/start", {})).headers.get("location")!).searchParams.get("state")!;
    await get(`/id/connections/google-drive/callback?state=${state}&code=${g.code("camille@gmail.com")}`);
    const page = await (await get("/id/connections")).text();
    expect(page).toContain("Envoyer la sauvegarde complète");
    const connectionId = /name="connection_id"><option value="([^"]+)"/.exec(page)![1]!;

    // backup.sh wrote one, then a second still being written (too fresh to send).
    const plain = randomBytes(20 * 1024 * 1024 + 5);
    writeFileSync(join(backups, "dada-20261220-0330.tar.gz"), randomBytes(1000));
    old(join(backups, "dada-20261220-0330.tar.gz"));
    writeFileSync(join(backups, "dada-20261221-0330.tar.gz"), plain);
    old(join(backups, "dada-20261221-0330.tar.gz"));
    writeFileSync(join(backups, "dada-20261221-1200.tar.gz"), randomBytes(10));

    // Sam cannot turn it on.
    expect((await post("/id/connections/install-backup", { connection_id: connectionId, enabled: "1", keep: "7" }, sam)).status).toBe(403);
    expect((await post("/id/connections/install-backup", { connection_id: connectionId, enabled: "1", keep: "7" })).status).toBe(303);
    await jobs.tick();
    const sent = [...g.files.values()].filter((f) => f.name.endsWith(".dadaenc"));
    expect(sent.map((f) => f.name)).toEqual(["dada-20261221-0330.tar.gz.dadaenc"]);
    const folder = g.files.get(sent[0]!.parents[0]!)!;
    expect(folder.name).toBe("Sauvegardes du serveur");
    expect(g.files.get(folder.parents[0]!)!.name).toBe("Dada Page");
    expect(await (await get("/id/connections")).text()).toContain("Dernière envoyée");

    // The recovery key, shown to the admin, opens it.
    const shown = ((await (await post("/id/connections/install-backup/key", {})).json()) as { key: string }).key;
    const key = Buffer.from(shown, "hex");
    // The page itself never carries it: masked until someone asks.
    expect(await (await get("/id/connections")).text()).not.toContain(shown);
    expect(decryptBackup(sent[0]!.bytes, key).equals(plain)).toBe(true);
    expect((await post("/id/connections/install-backup/key", {}, sam)).status).toBe(403);

    // Nothing new: nothing sent again. Asked again: sent again.
    await jobs.tick();
    expect([...g.files.values()].filter((f) => f.name.endsWith(".dadaenc")).length).toBe(1);
    await post("/id/connections/install-backup/now", {});
    await jobs.tick();
    expect([...g.files.values()].filter((f) => f.name.endsWith(".dadaenc")).length).toBe(2);

    // Turned off: nothing goes.
    await post("/id/connections/install-backup", { connection_id: connectionId, keep: "7" });
    old(join(backups, "dada-20261221-1200.tar.gz"));
    await jobs.tick();
    expect([...g.files.values()].filter((f) => f.name.endsWith(".dadaenc")).length).toBe(2);
  });
});

describe("install backup: checked copies, room on the server, a picked folder", () => {
  const prev = { jobs: process.env.DADA_CLOUD_JOBS, index: process.env.DADA_MEDIA_INDEX, dir: process.env.DADA_INSTALL_BACKUPS };
  const backups = mkdtempSync(join(tmpdir(), "dada-backups-"));
  const data = mkdtempSync(join(tmpdir(), "dada-data-"));
  const store = new Store(":memory:");
  let g: Awaited<ReturnType<typeof fakeGoogle>>;
  let base = "";
  let close: () => void;
  let jobs: CloudJobs;
  let cookie = "";
  let cx = "";
  let drive: Drive;

  const get = async (path: string) => (await fetch(`${base}${path}`, { headers: { cookie } })).text();
  const post = (path: string, form: Record<string, string>) =>
    fetch(`${base}${path}`, { method: "POST", redirect: "manual", headers: { cookie, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(form) });
  const pick = (folder_id: string) =>
    fetch(`${base}/id/connections/install-backup/folder`, { method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify({ connection_id: cx, folder_id }) });
  const shared = (name: string) => readFileSync(join(data, "update", name), "utf8");
  const archive = (stamp: string, bytes: Buffer) => {
    const path = join(backups, `dada-${stamp}.tar.gz`);
    writeFileSync(path, bytes);
    utimesSync(path, new Date(Date.now() - 3600_000), new Date(Date.now() - 3600_000));
  };
  const copies = () => [...g.files.values()].filter((f) => f.name.endsWith(".dadaenc"));

  beforeAll(async () => {
    process.env.DADA_CLOUD_JOBS = "off";
    process.env.DADA_MEDIA_INDEX = "off";
    process.env.DADA_INSTALL_BACKUPS = backups;
    g = await fakeGoogle();
    const config = loadConfig({ DADA_PUBLIC_URL: "http://localhost:4996", DADA_DATA_DIR: data, DADA_INTERNAL_SECRET: "s3cret" });
    const ws = store.createWorkspace("Studio", "selfhost");
    const owner = store.createUser("camille@example.com", "Camille", "owner-password");
    store.addMember(ws.id, owner.id, "owner");
    cookie = `dada_session=${store.createSession(owner.id)}`;
    const made = await createApp(config, store, { driveApp: { clientId: "cid", clientSecret: "csecret", apiKey: "key", appId: "123" }, googleUrls: g.urls });
    jobs = made.cloudJobs!;
    drive = (jobs as unknown as { d: { drive: Drive } }).d.drive;
    drive.retry = { tries: 4, firstMs: 1 };
    const server = made.app.listen(0);
    await new Promise((r) => server.once("listening", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    close = () => server.close();
    const state = new URL((await post("/id/connections/google-drive/start", {})).headers.get("location")!).searchParams.get("state")!;
    await get(`/id/connections/google-drive/callback?state=${state}&code=${g.code("camille@gmail.com")}`);
    cx = /name="connection_id"><option value="([^"]+)"/.exec(await get("/id/connections"))![1]!;
  });
  afterAll(() => {
    close();
    g.close();
    process.env.DADA_CLOUD_JOBS = prev.jobs;
    process.env.DADA_MEDIA_INDEX = prev.index;
    process.env.DADA_INSTALL_BACKUPS = prev.dir;
  });

  it("goes on after refusals and a lost answer; the server's archive may go only once checked and the key seen", async () => {
    const plain = randomBytes(40 * 1024 * 1024 + 9);
    archive("20261221-0330", plain);
    // The first piece is refused twice, the second arrives but its answer is lost, the last one is refused once.
    g.trouble.push(403, 503, "ok", "lost", 429);
    await post("/id/connections/install-backup", { connection_id: cx, enabled: "1", keep: "7", free_local: "1" });
    expect(shared("backup-auto")).toBe("on");
    await jobs.tick();
    expect(copies().length).toBe(1);
    // Nothing was sent again from the start.
    expect(g.puts.filter((p) => p.range?.startsWith("bytes 0-")).length).toBe(3);

    expect(shared("backup-sent")).toBe("");
    expect(await get("/id/connections")).toContain("rien n'est effacé du serveur avant");
    const key = ((await (await post("/id/connections/install-backup/key", {})).json()) as { key: string }).key;
    expect(decryptBackup(copies()[0]!.bytes, Buffer.from(key, "hex")).equals(plain)).toBe(true);
    expect(shared("backup-sent")).toBe(`dada-20261221-0330.tar.gz ${plain.length}\n`);
  });

  it("a damaged copy is removed, said, and never frees the server", async () => {
    archive("20261222-0330", randomBytes(5000));
    g.trouble.push("damaged");
    await jobs.tick();
    expect(copies().length).toBe(1);
    expect(shared("backup-sent")).not.toContain("20261222");
    expect(await get("/id/connections")).toContain("pas identique");
  });

  it("gives up when Google keeps refusing, instead of trying forever", async () => {
    g.trouble.push(...Array(200).fill(403));
    await post("/id/connections/install-backup/now", {});
    await jobs.tick();
    g.trouble.length = 0;
    expect(copies().length).toBe(1);
    expect(await get("/id/connections")).toMatch(/Drive a coupé|pas la suite/);
  });

  it("goes to a picked folder, in one sub-folder per install", async () => {
    const folder = g.picked("00 Sauvegardes", "application/vnd.google-apps.folder", "");
    const file = g.picked("Budget", "text/plain", "x");
    const closed = Object.assign(g.picked("Lecture seule", "application/vnd.google-apps.folder", ""), { readOnly: true });
    expect((await pick(file.id)).status).toBe(400);
    expect((await pick(closed.id)).status).toBe(403);
    expect((await pick(folder.id)).status).toBe(200);
    expect(await get("/id/connections")).toContain("00 Sauvegardes");
    await post("/id/connections/install-backup/now", {});
    await jobs.tick();
    const up = copies().find((f) => f.name.includes("20261222"))!;
    const sub = g.files.get(up.parents[0]!)!;
    expect(sub.name).toBe("Sauvegardes localhost:4996");
    expect(sub.parents).toEqual([folder.id]);
  });

  it("asks the server for a fresh archive when update.sh runs, and says when the server had no room", async () => {
    writeFileSync(join(data, "update", "heartbeat"), String(Math.floor(Date.now() / 1000)));
    await post("/id/connections/install-backup/now", {});
    expect(shared("backup-request")).toMatch(/^20/);
    writeFileSync(join(data, "update", "backup-status.json"), JSON.stringify({ state: "failed", at: new Date().toISOString(), message: "Pas assez de place sur le serveur." }));
    expect(await get("/id/connections")).toContain("Pas assez de place sur le serveur.");
    // Turned off: the scripts are told, and nothing may be removed any more.
    await post("/id/connections/install-backup", { connection_id: cx, keep: "7", free_local: "1" });
    expect(shared("backup-auto")).toBe("off");
    expect(shared("backup-sent")).toBe("");
  });
});

describe("backup.sh: room on the server, with a pretend docker", () => {
  const src = resolve(__dirname, "../../deploy/selfhost/backup.sh");
  /** An install folder with one 3 kB archive, and small stand-ins for docker and df. */
  const install = (freeKb: number, sent = "") => {
    const dir = mkdtempSync(join(tmpdir(), "dada-sh-"));
    for (const d of ["bin", "update", "backups"]) mkdirSync(join(dir, d));
    writeFileSync(join(dir, ".env"), "DADA_DOMAIN=pages.example.com\n");
    writeFileSync(join(dir, "backup.sh"), readFileSync(src), { mode: 0o755 });
    writeFileSync(join(dir, "update", "backup-sent"), sent);
    writeFileSync(join(dir, "backups", "dada-20261221-0330.tar.gz"), Buffer.alloc(3000));
    writeFileSync(join(dir, "bin", "df"), `#!/bin/sh\necho head; echo "disk 0 0 ${freeKb} 0 /"\n`, { mode: 0o755 });
    writeFileSync(
      join(dir, "bin", "docker"),
      `#!/bin/sh
echo "$COMPOSE_PROJECT_NAME: $*" >> "${dir}/calls"
case "$*" in
  "compose exec"*" core cat "*) for a; do f=$a; done; cat "${dir}/update/$(basename "$f")" ;;
  "compose exec"*) cat > "${dir}/update/backup-status.json" ;;
  "compose images"*) echo img ;;
  "ps "*) echo "other /srv/other"; echo "second ${dir}" ;;
  "volume inspect"*) exit 1 ;;
  *"--entrypoint du"*) echo "1000 /vol" ;;
  *"--entrypoint tar"*) for a; do case $a in /dest/*) printf new > "${dir}/backups/$(basename "$a")" ;; esac; done ;;
esac
`,
      { mode: 0o755 },
    );
    const run = (...args: string[]) => {
      const env = { ...process.env, PATH: `${dir}/bin:${process.env.PATH}` } as NodeJS.ProcessEnv;
      for (const k of ["COMPOSE_PROJECT_NAME", "BACKUP_DIR", "BACKUP_KEEP", "BACKUP_RCLONE_REMOTE"]) delete env[k];
      return spawnSync("sh", [join(dir, "backup.sh"), ...args], { env, encoding: "utf8" });
    };
    const list = () => readdirSync(join(dir, "backups")).filter((n) => n.endsWith(".tar.gz") || n.endsWith(".part"));
    return { dir, run, list, status: () => JSON.parse(readFileSync(join(dir, "update", "backup-status.json"), "utf8")) as { state: string; message: string } };
  };

  it("saves the install of its own folder, and keeps what is not on the Drive", () => {
    const i = install(10_000_000);
    const r = i.run();
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(readFileSync(join(i.dir, "calls"), "utf8")).toContain("second_core-data:/vol/core:ro");
    expect(i.list().length).toBe(2);
    expect(i.status().state).toBe("done");
    expect(readdirSync(i.dir)).not.toContain(".backup.lock");
  });

  it("removes only the archives sent and checked, of the same size", () => {
    const i = install(10_000_000, "dada-20261221-0330.tar.gz 3000\ndada-20261220-0330.tar.gz 5\n../.env 30\n");
    writeFileSync(join(i.dir, "backups", "dada-20261220-0330.tar.gz"), "not the same");
    expect(i.run("--tidy").status).toBe(0);
    expect(i.list()).toEqual(["dada-20261220-0330.tar.gz"]);
    expect(readdirSync(i.dir)).toContain(".env");
  });

  it("writes nothing when the disk has no room, and says why", () => {
    const i = install(150_000);
    const r = i.run();
    expect(r.status).toBe(1);
    expect(i.list()).toEqual(["dada-20261221-0330.tar.gz"]);
    expect(i.status()).toMatchObject({ state: "failed", message: expect.stringContaining("Pas assez de place") });
  });

  it("does not start while another one runs, but gets over one that died", () => {
    const i = install(10_000_000);
    mkdirSync(join(i.dir, ".backup.lock"));
    writeFileSync(join(i.dir, ".backup.lock", "pid"), String(process.pid));
    expect(i.run().status).toBe(1);
    expect(i.list().length).toBe(1);
    writeFileSync(join(i.dir, ".backup.lock", "pid"), "999999999");
    expect(i.run().status).toBe(0);
  });
});

describe("install backup on the hosted offer: only the copy on the Drive is theirs", () => {
  const prev = { jobs: process.env.DADA_CLOUD_JOBS, index: process.env.DADA_MEDIA_INDEX, dir: process.env.DADA_INSTALL_BACKUPS, managed: process.env.DADA_BACKUP_MANAGED };
  const backups = mkdtempSync(join(tmpdir(), "dada-backups-"));
  const data = mkdtempSync(join(tmpdir(), "dada-data-"));
  const store = new Store(":memory:");
  let g: Awaited<ReturnType<typeof fakeGoogle>>;
  let close = () => {};
  afterAll(() => {
    close();
    g?.close();
    for (const [k, v] of [["DADA_CLOUD_JOBS", prev.jobs], ["DADA_MEDIA_INDEX", prev.index], ["DADA_INSTALL_BACKUPS", prev.dir], ["DADA_BACKUP_MANAGED", prev.managed]] as const)
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
  });

  it("nothing about the server in the card, and never asks for our archives to be removed", async () => {
    Object.assign(process.env, { DADA_CLOUD_JOBS: "off", DADA_MEDIA_INDEX: "off", DADA_INSTALL_BACKUPS: backups, DADA_BACKUP_MANAGED: "1" });
    g = await fakeGoogle();
    const config = loadConfig({ DADA_PUBLIC_URL: "http://localhost:4997", DADA_DATA_DIR: data, DADA_INTERNAL_SECRET: "s3cret" });
    const ws = store.createWorkspace("Studio", "selfhost");
    const owner = store.createUser("lea@example.com", "Léa", "owner-password");
    store.addMember(ws.id, owner.id, "owner");
    const cookie = `dada_session=${store.createSession(owner.id)}`;
    const made = await createApp(config, store, { driveApp: { clientId: "cid", clientSecret: "csecret", apiKey: "key", appId: "123" }, googleUrls: g.urls });
    const server = made.app.listen(0);
    await new Promise((r) => server.once("listening", r));
    close = () => server.close();
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const get = async (path: string) => (await fetch(`${base}${path}`, { headers: { cookie } })).text();
    const post = (path: string, form: Record<string, string>) =>
      fetch(`${base}${path}`, { method: "POST", redirect: "manual", headers: { cookie, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(form) });
    const state = new URL((await post("/id/connections/google-drive/start", {})).headers.get("location")!).searchParams.get("state")!;
    await get(`/id/connections/google-drive/callback?state=${state}&code=${g.code("lea@gmail.com")}`);
    const cx = /name="connection_id"><option value="([^"]+)"/.exec(await get("/id/connections"))![1]!;
    await post("/id/connections/install-backup", { connection_id: cx, enabled: "1", keep: "7", free_local: "1" });

    let page = await get("/id/connections");
    expect(page).toContain("La première partira cette nuit");
    for (const word of ["Libérer la place", "update.sh", "Sauvegarder maintenant", "deploy/selfhost/decrypt-backup.sh fichier"]) expect(page).not.toContain(word);

    const path = join(backups, "dada-20261223-0300.tar.gz");
    writeFileSync(path, randomBytes(5000));
    utimesSync(path, new Date(Date.now() - 3600_000), new Date(Date.now() - 3600_000));
    await post("/id/connections/install-backup/key", {});
    await made.cloudJobs!.tick();
    expect([...g.files.values()].filter((f) => f.name.endsWith(".dadaenc")).length).toBe(1);
    expect(readFileSync(join(data, "update", "backup-sent"), "utf8")).toBe("");

    // A night that failed is said without the server's details.
    writeFileSync(join(data, "update", "backup-status.json"), JSON.stringify({ state: "failed", at: new Date().toISOString(), message: "Pas assez de place sur le serveur" }));
    page = await get("/id/connections");
    expect(page).toContain("vous n'avez rien à faire");
    expect(page).not.toContain("Pas assez de place");
  });
});
