import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.ts";
import type { CloudJobs } from "../src/cloud-jobs.ts";
import { loadConfig } from "../src/config.ts";
import { Store } from "../src/db.ts";
import { decryptBackup, encryptedSource, toRemove } from "../src/install-backup.ts";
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
    expect(page).toContain("Chaque nuit, envoyer la sauvegarde complète");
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
    const keyPage = await (await post("/id/connections/install-backup/key", {})).text();
    const key = Buffer.from(/user-select:all;word-break:break-all">([0-9a-f]{64})</.exec(keyPage)![1]!, "hex");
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
