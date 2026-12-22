import { createHash, randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, symlinkSync, truncateSync, writeFileSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import express from "express";
import { afterEach, describe, expect, it } from "vitest";
import type { ArtifactServerBridge } from "../src/artifact-server.ts";
import { createApp } from "../src/app.ts";
import { accessLink } from "../src/access-links.ts";
import { loadConfig } from "../src/config.ts";
import { Store } from "../src/db.ts";
import { emailHash } from "../src/hub.ts";
import { LogMailer } from "../src/mail.ts";
import { fetchArchive, Moves, placeReady, readCode, sendArchive, versionProblem, type Sending } from "../src/move.ts";
import { linkRewriter, manifestDigest, rebase } from "../src/move-rebase.ts";
import { Updates } from "../src/updates.ts";
import { VersionStore } from "../src/versions.ts";
import { Browser, fakeBridge, listen, signInWithCode } from "./helpers.ts";

const A = { domain: "pages.example.com", content: "example-pages.com" };
const B = { domain: "studio.dadapage.test", content: "studio.content.test" };
const TOKEN = "ab12".repeat(10);
const tmp = () => mkdtempSync(join(tmpdir(), "dada-move-"));
const sha = (b: string | Buffer) => createHash("sha256").update(b).digest("hex");

describe("links to the old address", () => {
  const r = linkRewriter(A, B);
  it("changes app and page addresses, in HTML, JSON and encoded addresses", () => {
    expect(r(`<a href="https://pages.example.com/id/x">`)).toBe(`<a href="https://studio.dadapage.test/id/x">`);
    expect(r(`{"u":"https:\\/\\/pages.example.com\\/a"}`)).toBe(`{"u":"https:\\/\\/studio.dadapage.test\\/a"}`);
    expect(r("next=https%3A%2F%2Fpages.example.com%2Fa")).toBe("next=https%3A%2F%2Fstudio.dadapage.test%2Fa");
    expect(r(`https://${TOKEN}.example-pages.com/i.png`)).toBe(`https://${TOKEN}.studio.content.test/i.png`);
  });
  it("leaves other sites alone", () => {
    for (const s of ["https://pages.example.com.evil.org/", "https://my-pages.example.com/", "https://www.example-pages.com/", "write to pages.example.com"]) expect(r(s)).toBe(s);
  });
});

/** A small install on disk: accounts, one page in the library, one version kept with git. */
function install() {
  const dir = tmp();
  const core = join(dir, "core");
  const library = join(dir, "library");
  mkdirSync(join(library, "data", "blobs"), { recursive: true });
  mkdirSync(core);
  const store = new Store(core);
  const ws = store.createWorkspace("Studio Nord", "selfhost");
  const lea = store.createUser("lea@example.com", "Léa");
  store.addMember(ws.id, lea.id, "owner");
  const session = store.createSession(lea.id);
  store.setSetting("oidc.jwks", "{}");
  store.setSetting("theme.note", "voir https://pages.example.com/id/a");
  store.db.close();

  const html = `<img src="https://pages.example.com/id/media/med_1/a.png">`;
  const lib = new DatabaseSync(join(library, "data", "artifact-server.db"));
  lib.exec(`CREATE TABLE versions (id TEXT, entry_path TEXT, routing_mode TEXT, manifest_digest TEXT);
    CREATE TABLE manifest_entries (version_id TEXT, path TEXT, size INTEGER, media_type TEXT, sha256 TEXT, disposition TEXT);
    CREATE TABLE external_identities (provider TEXT, subject TEXT);
    INSERT INTO external_identities VALUES ('oidc:https://pages.example.com/id', 'u1');
    INSERT INTO versions VALUES ('v1', 'index.html', 'static', 'old');`);
  lib.prepare("INSERT INTO manifest_entries VALUES ('v1', 'index.html', ?, 'text/html', ?, 'inline')").run(html.length, sha(html));
  mkdirSync(join(library, "data", "blobs", sha(html).slice(0, 2)));
  writeFileSync(join(library, "data", "blobs", sha(html).slice(0, 2), sha(html)), html);
  lib.close();

  const git = join(core, "git", ws.id);
  mkdirSync(git, { recursive: true });
  writeFileSync(join(git, "page.html"), html);
  const run = (...args: string[]) => execFileSync("git", ["-c", "user.name=Camille", "-c", "user.email=camille@example.com", ...args], { cwd: git, encoding: "utf8" });
  run("init", "-q");
  run("add", ".");
  run("commit", "-q", "-m", "Page");
  return { dir, core, library, git, run, html, session };
}

describe("a whole install at a new address", () => {
  it("keeps people, changes links, pages, sign-ins and versions, and ends old sessions", () => {
    const i = install();
    // An archive could carry a program for git to run.
    writeFileSync(join(i.git, ".git", "config"), `[core]\n\tfsmonitor = "touch ${i.dir}/pwned"\n`);
    mkdirSync(join(i.git, ".git", "hooks"), { recursive: true });
    writeFileSync(join(i.git, ".git", "hooks", "pre-commit"), `#!/bin/sh\ntouch ${i.dir}/pwned\n`, { mode: 0o755 });

    const report = rebase({ core: i.core, library: i.library, from: A, to: B, owner: "lea@example.com" });
    expect(report).toMatchObject({ people: 1, pages: 1, versions: 1, owners: ["lea@example.com"] });

    const db = new DatabaseSync(join(i.core, "core.sqlite"));
    expect(db.prepare("SELECT COUNT(*) AS n FROM sessions").get()).toMatchObject({ n: 0 });
    expect(db.prepare("SELECT value FROM settings WHERE key = 'theme.note'").get()).toMatchObject({ value: "voir https://studio.dadapage.test/id/a" });
    expect(db.prepare("SELECT value FROM settings WHERE key = 'oidc.jwks'").get()).toBeUndefined();

    const lib = new DatabaseSync(join(i.library, "data", "artifact-server.db"));
    expect(lib.prepare("SELECT provider FROM external_identities").get()).toMatchObject({ provider: "oidc:https://studio.dadapage.test/id" });
    const entry = lib.prepare("SELECT sha256, size FROM manifest_entries").get() as { sha256: string; size: number };
    const blob = readFileSync(join(i.library, "data", "blobs", entry.sha256.slice(0, 2), entry.sha256));
    expect(blob.toString()).toBe(i.html.replace(A.domain, B.domain));
    expect([sha(blob), blob.length]).toEqual([entry.sha256, entry.size]);
    const v = lib.prepare("SELECT * FROM versions").get() as { entry_path: string; routing_mode: string; manifest_digest: string };
    expect(v.manifest_digest).toBe(manifestDigest(lib, "v1", v));

    expect(readFileSync(join(i.git, "page.html"), "utf8")).toContain(B.domain);
    expect(i.run("status", "--porcelain")).toBe("");
    expect(i.run("show", "HEAD~1:page.html")).toContain(A.domain);
    expect(() => readFileSync(join(i.dir, "pwned"))).toThrow();
  });

  it("at the same address, a restore changes nothing: people stay signed in", () => {
    const i = install();
    expect(rebase({ core: i.core, library: i.library, from: A, to: A })).toMatchObject({ links: 0, pages: 0, versions: 0 });
    const db = new DatabaseSync(join(i.core, "core.sqlite"));
    expect(db.prepare("SELECT COUNT(*) AS n FROM sessions").get()).toMatchObject({ n: 1 });
  });

  it("refuses another owner, and anything that is not a plain file", () => {
    const i = install();
    expect(() => rebase({ core: i.core, library: i.library, from: A, to: B, owner: "sam@example.com" })).toThrow(/owner/);
    symlinkSync("/etc/passwd", join(i.core, "media-link"));
    expect(() => rebase({ core: i.core, library: i.library, from: A, to: B })).toThrow(/plain file/);
  });
});

describe("moving between one's own server and the hosted offer", () => {
  const closing: (() => void)[] = [];
  afterEach(() => closing.splice(0).forEach((c) => c()));

  /** One install; `hosted` gives it a host that notes what it is asked. */
  const start = async (hosted: boolean, port: number) => {
    const asked: Record<string, unknown>[] = [];
    const hubApp = express();
    hubApp.post("/id/cells/move", express.json(), (req, res) => {
      asked.push({ ...req.body, auth: req.get("authorization") });
      res.json({ ok: true });
    });
    const hub = await listen(hubApp);
    const url = `http://localhost:${port}`;
    const dataDir = tmp();
    const store = new Store(dataDir);
    const mailer = new LogMailer();
    const config = loadConfig({ DADA_PUBLIC_URL: url, DADA_DATA_DIR: dataDir, DADA_CONTENT_DOMAIN: "content.test", DADA_OWNER_EMAIL: "lea@example.com" });
    const made = await createApp(config, store, {
      mailer,
      social: [],
      bridge: fakeBridge() as unknown as ArtifactServerBridge,
      versions: new VersionStore(":memory:"),
      updates: new Updates({ current: "v1.2.0", repo: null, dir: null }),
      linkHub: null,
      hub: hosted ? { url: hub.url, cellId: "cell_1", cellToken: "secret" } : null,
    });
    const server = made.app.listen(port);
    await new Promise((r) => server.once("listening", r));
    closing.push(() => server.close(), hub.close);
    const ws = store.createWorkspace("Studio Nord", "selfhost");
    store.addMember(ws.id, store.createUser("lea@example.com", "Léa").id, "owner");
    const lea = new Browser(() => url);
    await signInWithCode(lea, mailer, "lea@example.com");
    const page = async () => (await lea.get("/id/move")).text();
    return { url, store, ws, dataDir, asked, lea, mailer, page, moves: new Moves(dataDir) };
  };
  const codeOf = (html: string, side: string) => new RegExp(`http://localhost:\\d+/id/move/${side}/mv_[a-f0-9]{16}#[\\w-]{32}`).exec(html)![0];
  const about = { version: "v1.1.0", people: 3, owners: [emailHash("lea@example.com")] };
  const archive = (bytes: number) => {
    const file = join(tmp(), "a.tar.gz");
    writeFileSync(file, randomBytes(bytes));
    return file;
  };

  it("sends an archive in parts to an empty organisation, which asks its host to put it in place", async () => {
    const to = await start(true, 5271);
    const from = await start(false, 5272);
    expect((await to.lea.post("/id/move/receive", {})).status).toBe(303);
    const code = codeOf(await to.page(), "in");

    // The app only asks public addresses: this machine's own is refused, unless the tests allow it.
    expect(await (await from.lea.post("/id/move/send", { code })).text()).toContain("Ce code ne marche pas");
    process.env.DADA_THEMES_ALLOW_PRIVATE_FETCH = "1";
    closing.push(() => delete process.env.DADA_THEMES_ALLOW_PRIVATE_FETCH);
    // The other side checks the code, shows what it means, and only then notes the move for the server's script.
    const check = await from.lea.post("/id/move/send", { code });
    expect(await check.text()).toContain("Vérifier avant de partir");
    expect(from.moves.read("send.json")).toBeNull();
    expect((await from.lea.post("/id/move/send", { code, go: "1" })).status).toBe(303);
    expect(from.moves.read<Sending>("send.json")).toMatchObject({ status: "requested", to: { org: "Studio Nord", domain: "localhost:5271" } });

    const file = archive(100_000);
    let cut = 0;
    const flaky: typeof fetch = (url, init) => (init?.method === "PUT" && cut++ === 1 ? Promise.reject(new Error("cut")) : fetch(url, init));
    const done = sendArchive({
      code: readCode(code, "in"), file, about, partBytes: 30_000, waitMs: 20, fetch: flaky,
      // What the host's provisioner writes once restore.sh is through.
      progress: (p) => p.status === "restoring" && to.moves.write("in-result.json", { id: readCode(code, "in").id, state: "done" }),
    });
    await done;
    expect(readFileSync(join(to.dataDir, "moves", "in.tar.gz")).equals(readFileSync(file))).toBe(true);
    expect(to.asked).toEqual([{ id: readCode(code, "in").id, action: "restore", max_bytes: 5e9, auth: "Bearer secret" }]);
    expect(await to.page()).toContain("Le déménagement est terminé");
    // Used once.
    await expect(sendArchive({ code: readCode(code, "in"), file, about, waitMs: 20 })).rejects.toThrow(/déjà servi/);
  });

  it("sends a file over 4 GB from the right place, in hundreds of parts a minute", async () => {
    const file = join(tmp(), "big.tar.gz");
    const size = 2 ** 32 + 3_000_000;
    writeFileSync(file, "");
    truncateSync(file, size);
    const end = randomBytes(1_000_000);
    const fd = openSync(file, "r+");
    writeSync(fd, end, 0, end.length, size - end.length);
    closeSync(fd);
    let received = size - 2_000_000;
    let tail = Buffer.alloc(0);
    const host: typeof fetch = async (url, init) => {
      if (init?.method === "PUT") {
        const part = Buffer.from(init.body as Uint8Array);
        expect(Number(new URL(String(url)).searchParams.get("offset"))).toBe(received);
        received += part.length;
        tail = Buffer.concat([tail, part]);
      }
      return Response.json({ received, status: "done" });
    };
    await sendArchive({ code: { url: "https://org.example.com/id/move/in/mv_1", token: "t" } as never, file, about, partBytes: 300_000, waitMs: 1, fetch: host });
    expect(received).toBe(size);
    expect(tail.subarray(-end.length).equals(end)).toBe(true);
  }, 60_000);

  it("asks the new place before making the archive", async () => {
    const at = (over: object) => (async () => Response.json({ status: "waiting", version: "v1.2.0", limit: 5e9, ...over })) as typeof fetch;
    const c = { url: "https://org.example.com/id/move/in/mv_1", token: "t" } as never;
    await placeReady(c, "v1.2.0", 4e9, at({}));
    await placeReady(c, "v1.2.0", 9e12, at({ limit: null }));
    await expect(placeReady(c, "v1.2.0", 15e9, at({}))).rejects.toThrow(/option Stockage/);
    await expect(placeReady(c, "v1.3.0", 1, at({}))).rejects.toThrow(/plus récente/);
    await expect(placeReady(c, "v1.2.0", 1, at({ status: "done" }))).rejects.toThrow(/déjà servi/);
  });

  it("lets a fast server send without a limit, and stops someone who tries secrets", async () => {
    const to = await start(true, 5278);
    await to.lea.post("/id/move/receive", {});
    const code = readCode(codeOf(await to.page(), "in"), "in");
    const get = (token: string) => fetch(code.url, { headers: { authorization: `Bearer ${token}` } }).then((r) => r.status);
    for (let i = 0; i < 100; i++) expect(await get(code.token)).toBe(200);
    const tries = [];
    for (let i = 0; i < 65; i++) tries.push(await get("x".repeat(32)));
    expect(tries[0]).toBe(404);
    expect(tries.at(-1)).toBe(429);
  });

  it("refuses a wrong secret, a newer version, a missing owner, too big, and a place with content", async () => {
    const to = await start(true, 5273);
    await to.lea.post("/id/move/receive", {});
    const code = readCode(codeOf(await to.page(), "in"), "in");
    const file = archive(1000);
    const send = (over: object = {}, c = code) => sendArchive({ code: c, file, about: { ...about, ...over }, waitMs: 20 });
    await expect(send({}, { ...code, token: "x".repeat(32) })).rejects.toThrow(/ne marche pas/);
    await expect(send({ version: "v1.3.0" })).rejects.toThrow(/plus récente/);
    await expect(send({ owners: [] })).rejects.toThrow(/lea@example.com/);
    const big = await fetch(code.url, { method: "POST", headers: { authorization: `Bearer ${code.token}`, "content-type": "application/json" }, body: JSON.stringify({ ...about, size: 6e9, sha256: "a".repeat(64) }) });
    expect(big.status).toBe(413);
    to.store.db.prepare("INSERT INTO media_files (id, workspace_id, name, mime, bytes, sha256, created_by, created_at) VALUES ('m','w','a','image/png',1,'x','u','2026')").run();
    await expect(send()).rejects.toThrow(/contenu/);
  });

  it("prepares an archive for one's own server, fetched whole and only with its code", async () => {
    const org = await start(true, 5274);
    await org.lea.post("/id/move/export", {});
    const m = org.moves.read<{ id: string; code: string }>("out.json")!;
    expect(org.asked).toEqual([{ id: m.id, action: "export", auth: "Bearer secret" }]);
    expect(await org.page()).toContain("L&#39;archive se prépare".replace("&#39;", "'"));
    const data = randomBytes(50_000);
    writeFileSync(join(org.dataDir, "moves", `${m.id}.tar.gz`), data);
    org.moves.write("out-result.json", { id: m.id, state: "done", size: data.length, sha256: sha(data) });
    expect(codeOf(await org.page(), "out")).toBe(m.code);

    const file = join(tmp(), "in.tar.gz");
    writeFileSync(`${file}.part`, data.subarray(0, 20_000));
    await fetchArchive(readCode(m.code, "out"), file, { waitMs: 20 });
    expect(readFileSync(file).equals(data)).toBe(true);
    expect((await fetch(m.code.split("#")[0]!)).status).toBe(404);
  });

  it("is for owners; an agent can ask and follow, never start nor read the archive's code", async () => {
    const org = await start(true, 5275);
    org.store.addMember(org.ws.id, org.store.createUser("sam@example.com", "Sam").id, "admin");
    const sam = new Browser(() => org.url);
    await signInWithCode(sam, org.mailer, "sam@example.com");
    expect((await sam.get("/id/move")).status).toBe(403);
    expect((await sam.post("/id/move/export", {})).status).toBe(403);
    expect((await sam.get("/id/api/move")).status).toBe(403);

    const ask = await fetch(`${org.url}/id/api/move/request`, { method: "POST", headers: { cookie: org.lea.cookie, "content-type": "application/json" }, body: JSON.stringify({ action: "export" }) });
    expect(await ask.json()).toMatchObject({ status: "waiting_for_person" });
    expect(org.asked).toEqual([]);
    await org.lea.post("/id/move/export", {});
    const state = await (await org.lea.get("/id/api/move")).text();
    expect(JSON.parse(state)).toMatchObject({ side: "hosted", archive: { status: "preparing" } });
    expect(state).not.toContain("/id/move/out/");
  });

  it("gives a one-time link to choose a password, on one's own server only", async () => {
    const own = await start(false, 5276);
    const path = new URL(accessLink(own.store, own.url, own.store.userByEmail("lea@example.com")!.id)).pathname;
    const b = new Browser(() => own.url);
    expect((await b.get(path)).status).toBe(200);
    expect((await b.post(path, { password: "court" })).status).toBe(400);
    expect((await b.post(path, { password: "un long mot de passe" })).status).toBe(303);
    expect(own.store.checkPassword("lea@example.com", "un long mot de passe")?.name).toBe("Léa");
    expect((await b.get(path)).status).toBe(410);
    const hosted = await start(true, 5277);
    expect((await fetch(accessLink(hosted.store, hosted.url, hosted.store.userByEmail("lea@example.com")!.id))).status).toBe(404);
  });

  it("knows which version may go where", () => {
    expect(versionProblem("v1.2.0", "v1.1.0")).toContain("plus récente");
    expect(versionProblem("v1.1.0", "v1.1.0-004ff35")).toBeNull();
    expect(versionProblem("dev", "v1.1.0")).toBeNull();
  });
});
