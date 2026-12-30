import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { createServer as createTcp, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { HocuspocusProvider, HocuspocusProviderWebsocket } from "@hocuspocus/provider";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { packDoc } from "../server/transfer.js";

/**
 * The real server, in front of a stand-in for core. Camille works in the project, Léa only reads it,
 * Nora is in the team but not in the project, Sam is a guest of another project. Paul may suggest, Inès only comments.
 */
const EDITOR = ["view", "comment", "propose", "edit"];
const ROLES: Record<string, string[]> = { camille: EDITOR, lea: ["view"], nora: [], sam: [], paul: ["view", "comment", "propose"], ines: ["view", "comment"] };
/** Documents no project holds yet: the team's, never a guest's. */
const LOOSE: Record<string, string[]> = { camille: EDITOR, lea: [], nora: EDITOR, sam: [], paul: [], ines: [] };
const filed = new Set<string>();

let core: Server;
let write: ChildProcess;
let base = "";
let doc = "";
let loose = "";

const freePort = () =>
  new Promise<number>((done) => {
    const s = createTcp().listen(0, () => {
      const { port } = s.address() as AddressInfo;
      s.close(() => done(port));
    });
  });
const as = (who: string) => ({ cookie: `dada_session=${who}` });

beforeAll(async () => {
  core = createServer(async (req, res) => {
    const who = String(req.headers["x-dada-user"] ?? /dada_session=(\w+)/.exec(req.headers.cookie ?? "")?.[1] ?? "");
    const url = new URL(req.url!, "http://core");
    const send = (status: number, body: unknown) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
    if (!ROLES[who]) return send(401, {});
    if (url.pathname.endsWith("/rights")) {
      const ref = url.searchParams.get("ref")!;
      return send(200, { filed: filed.has(ref), rights: (filed.has(ref) ? ROLES : LOOSE)[who] });
    }
    if (url.pathname.endsWith("/tree")) {
      const items = [...filed].filter(() => ROLES[who]!.length).map((ref) => ({ kind: "write", ref, folder_id: null }));
      return send(200, { folders: [], items });
    }
    if (url.pathname.endsWith("/items")) {
      let body = "";
      for await (const c of req) body += c;
      if (!ROLES[who]!.includes("edit")) return send(403, {});
      const { ref, folder_id } = JSON.parse(body);
      if (folder_id) filed.add(ref);
      return send(200, { id: "itm_1" });
    }
    send(200, { results: [] });
  });
  await new Promise<void>((done) => core.listen(0, () => done()));
  const port = await freePort();
  base = `http://localhost:${port}`;
  write = spawn(process.execPath, ["--import", "tsx", path.join(import.meta.dirname, "../server/main.ts")], {
    env: {
      ...process.env,
      PORT: String(port),
      PUBLIC_URL: base,
      DATA_DIR: mkdtempSync(path.join(tmpdir(), "write-rights-")),
      CORE_URL: `http://localhost:${(core.address() as AddressInfo).port}`,
      DADA_INTERNAL_SECRET: "s3cret",
    },
    stdio: "ignore",
  });
  for (let i = 0; i < 100 && !(await fetch(`${base}/healthz`).catch(() => null)); i++) await new Promise((r) => setTimeout(r, 100));
  const make = async (title: string, folder_id?: string) => {
    const r = await fetch(`${base}/api/docs`, { method: "POST", headers: { ...as("camille"), "content-type": "application/json" }, body: JSON.stringify({ title, folder_id }) });
    return ((await r.json()) as { id: string }).id;
  };
  doc = await make("Contrat", "fld_1");
  loose = await make("Note");
}, 20_000);
afterAll(() => {
  write?.kill();
  core?.close();
});

/** Opens the live document; says how the server let the person in. */
async function open(who: string, id: string) {
  const socket = new HocuspocusProviderWebsocket({
    url: base.replace("http", "ws") + "/collab",
    WebSocketPolyfill: class extends WebSocket {
      constructor(url: string) {
        // Node's own WebSocket takes headers; the browser's types do not know it.
        super(url, { headers: as(who) } as never);
      }
    },
  });
  const document = new Y.Doc();
  let provider!: HocuspocusProvider;
  const scope = await new Promise<string>((done) => {
    provider = new HocuspocusProvider({
      websocketProvider: socket,
      name: id,
      document,
      onSynced: () => done(String(provider.authorizedScope)),
      onAuthenticationFailed: () => done("refused"),
    });
    provider.attach();
  });
  return { scope, document, title: () => document.getMap("meta").get("title"), close: () => (provider.destroy(), socket.destroy()) };
}

const agent = async (who: string, name: string, args: Record<string, unknown>) => {
  const r = await fetch(`${base}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "x-dada-user": who },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  return r.text();
};

describe("a document in a project", () => {
  it("opens for the project, not for a guest of another one nor a member who is not in it", async () => {
    for (const p of ["/api/docs/ID/cover", "/api/docs/ID/history"]) {
      const status = async (who: string) => (await fetch(base + p.replace("ID", doc), { headers: as(who) })).status;
      expect([p, await status("camille"), await status("lea"), await status("nora"), await status("sam")]).toEqual([p, 200, 200, 404, 404]);
    }
    expect((await fetch(`${base}/api/docs/${doc}/cover`)).status).toBe(401);
  });

  it("is edited live by editors, only read by readers, closed to the others", async () => {
    const camille = await open("camille", doc);
    const lea = await open("lea", doc);
    expect([camille.scope, lea.scope]).toEqual(["read-write", "readonly"]);
    expect(lea.title()).toBe("Contrat");
    lea.document.getMap("meta").set("title", "Changé par Léa");
    await new Promise((r) => setTimeout(r, 300));
    expect(camille.title()).toBe("Contrat");
    for (const who of ["nora", "sam"]) {
      const other = await open(who, doc);
      expect([other.scope, other.title()]).toEqual(["refused", undefined]);
      other.close();
    }
    camille.close();
    lea.close();
  });

  it("takes the comments of someone who may only comment, and nothing else", async () => {
    const wait = () => new Promise((r) => setTimeout(r, 300));
    const camille = await open("camille", doc);
    const ines = await open("ines", doc);
    ines.document.getMap("threads").set("t1", "Bien");
    await wait();
    expect(camille.document.getMap("threads").get("t1")).toBe("Bien");
    ines.document.getMap("meta").set("title", "Changé par Inès");
    await wait();
    expect(camille.title()).toBe("Contrat");
    // Refused for good: what she sends next does not carry the first change along.
    ines.document.getMap("threads").set("t2", "Encore");
    await wait();
    expect([camille.title(), camille.document.getMap("threads").has("t2")]).toEqual(["Contrat", false]);
    ines.close();
    const paul = await open("paul", doc);
    paul.document.getArray("pages").push([{ id: "x" }]);
    await wait();
    expect(camille.document.getArray("pages").length).toBe(0);
    paul.close();
    camille.close();
  });

  it("goes back to a version only for someone who may edit", async () => {
    const restore = async (who: string) =>
      (await fetch(`${base}/api/docs/${doc}/history/none/restore`, { method: "POST", headers: { ...as(who), "content-type": "application/json" }, body: "{}" })).json();
    expect(await restore("camille")).toEqual({ error: "No such version." });
    expect(await restore("lea")).toMatchObject({ error: expect.stringContaining("read this document") });
    expect(await restore("sam")).toEqual({ error: "No such document." });
  });

  it("gives an agent the rights of its person", async () => {
    expect(await agent("camille", "read_document", { document_id: doc })).toContain("Contrat");
    expect(await agent("lea", "read_document", { document_id: doc })).toContain("Contrat");
    expect(await agent("lea", "rename_document", { document_id: doc, title: "X" })).toContain("does not allow");
    expect(await agent("sam", "read_document", { document_id: doc })).toContain("No document with id");
    expect(await agent("sam", "rename_document", { document_id: doc, title: "X" })).toContain("No document with id");
    expect(await agent("sam", "list_documents", {})).not.toContain("Contrat");
  });
});

describe("a document no project holds yet", () => {
  it("is the team's, not a guest's", async () => {
    const status = async (who: string) => (await fetch(`${base}/api/docs/${loose}/cover`, { headers: as(who) })).status;
    expect([await status("camille"), await status("nora"), await status("sam")]).toEqual([200, 200, 404]);
    expect(await agent("nora", "read_document", { document_id: loose })).toContain("Note");
  });

  it("is not created by someone who may not add one", async () => {
    const r = await fetch(`${base}/api/docs`, { method: "POST", headers: { ...as("sam"), "content-type": "application/json" }, body: JSON.stringify({ title: "Essai" }) });
    expect(r.status).toBe(403);
  });
});

describe("pictures in a document", () => {
  // A 1×1 PNG.
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
  const send = (who: string, body: Buffer | string = png, type = "image/png") =>
    fetch(`${base}/api/docs/${doc}/files?name=photo.png`, { method: "POST", headers: { ...as(who), "content-type": type }, body: typeof body === "string" ? body : new Uint8Array(body) });

  it("are added only by people who may edit the document", async () => {
    expect((await send("lea")).status).toBe(403);
    expect((await send("nora")).status).toBe(404);
    expect((await send("sam")).status).toBe(404);
    expect((await fetch(`${base}/api/docs/${doc}/files`, { method: "POST", headers: { "content-type": "image/png" }, body: new Uint8Array(png) })).status).toBe(401);
    expect((await send("camille", "<html><script>x</script></html>", "image/png")).status).toBe(415);
    expect((await send("camille", "#!/bin/sh", "text/plain")).status).toBe(415);
  });

  it("are seen only by people who may read the document", async () => {
    const r = await send("camille");
    expect(r.status).toBe(201);
    const { url } = (await r.json()) as { url: string };
    const path = new URL(url).pathname;
    const get = (who?: string) => fetch(`${base}${path}`, { headers: who ? as(who) : {} });
    const own = await get("camille");
    expect(own.status).toBe(200);
    expect(own.headers.get("content-type")).toBe("image/png");
    expect(Buffer.from(await own.arrayBuffer()).equals(png)).toBe(true);
    expect((await get("lea")).status).toBe(200);
    expect((await get("nora")).status).toBe(404);
    expect((await get("sam")).status).toBe(404);
    expect((await get()).status).toBe(401);
    // For a document shared by link, another Dada service may ask for it.
    const inside = (secret?: string) => fetch(`${base}${path.replace("/api/", "/internal/")}`, { headers: secret ? { "x-dada-internal-secret": secret } : {} });
    expect((await inside("s3cret")).status).toBe(200);
    expect((await inside("wrong")).status).toBe(404);
    expect((await inside()).status).toBe(404);
    // Another document's address does not reach this file.
    expect((await fetch(`${base}${path.replace(doc, loose)}`, { headers: as("camille") })).status).toBe(404);
  });
});

describe("a document renamed or erased by the app", () => {
  const inside = (path: string, method: string, secret = "s3cret", body?: unknown) =>
    fetch(`${base}/internal/docs/${path}`, { method, headers: { "x-dada-internal-secret": secret, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }).then((r) => r.status);

  it("takes its new title while someone has it open", async () => {
    const r = await fetch(`${base}/api/docs`, { method: "POST", headers: { ...as("camille"), "content-type": "application/json" }, body: JSON.stringify({ title: "Avant", folder_id: "fld_1" }) });
    const { id } = (await r.json()) as { id: string };
    const live = await open("camille", id);
    expect(await inside(`${id}/title`, "PUT", "wrong", { title: "Non" })).toBe(404);
    expect(await inside(`${id}/title`, "PUT", "s3cret", { title: " " })).toBe(400);
    expect(await inside("none/title", "PUT", "s3cret", { title: "x" })).toBe(404);
    expect(await inside(`${id}/title`, "PUT", "s3cret", { title: "Après" })).toBe(200);
    await expect.poll(live.title).toBe("Après");
    live.close();
  });

  it("is erased for good, even with a screen still open on it", async () => {
    const r = await fetch(`${base}/api/docs`, { method: "POST", headers: { ...as("camille"), "content-type": "application/json" }, body: JSON.stringify({ title: "À effacer", folder_id: "fld_1" }) });
    const { id } = (await r.json()) as { id: string };
    const live = await open("camille", id);
    expect(await inside(id, "DELETE", "wrong")).toBe(404);
    expect((await inside(`${id}/state`, "GET"))).toBe(200);
    expect(await inside(id, "DELETE")).toBe(200);
    live.document.getMap("meta").set("title", "Trop tard");
    await new Promise((done) => setTimeout(done, 1500));
    live.close();
    expect(await inside(`${id}/state`, "GET")).toBe(404);
    expect(await open("camille", id).then((again) => (again.close(), again.scope))).toBe("refused");
    // Asked again after a lost answer.
    expect(await inside(id, "DELETE")).toBe(200);
    // Its id is not given to another document: that one could not be opened.
    const again = await fetch(`${base}/internal/docs`, {
      method: "POST",
      headers: { "x-dada-internal-secret": "s3cret", "content-type": "application/x-dada-doc" },
      body: new Uint8Array(packDoc({ id, title: "Autre", markdown: "Bonjour" }, new Uint8Array())),
    });
    expect(again.status).toBe(409);
    expect(await inside(`${doc}/state`, "GET")).toBe(200);
  });
});
