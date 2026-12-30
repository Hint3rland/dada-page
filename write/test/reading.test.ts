import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { chmod, readFile } from "node:fs/promises";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { DefaultThreadStoreAuth } from "@blocknote/core/comments";
import { YjsThreadStore } from "@blocknote/core/yjs";
import { HocuspocusProvider, HocuspocusProviderWebsocket } from "@hocuspocus/provider";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as Y from "yjs";

/** The real server, on its own (no core): an agent that only reads a document leaves it as it was, date included. */
const dataDir = mkdtempSync(path.join(tmpdir(), "write-reading-"));
let write: ChildProcess;
let base = "";

const freePort = () =>
  new Promise<number>((done) => {
    const s = createServer().listen(0, () => {
      const { port } = s.address() as AddressInfo;
      s.close(() => done(port));
    });
  });
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

beforeAll(async () => {
  const port = await freePort();
  base = `http://localhost:${port}`;
  const env: NodeJS.ProcessEnv = { ...process.env, PORT: String(port), PUBLIC_URL: base, DATA_DIR: dataDir, DADA_INTERNAL_SECRET: "s3cret" };
  for (const k of ["CORE_URL", "LIBRARY_URL", "WRITE_SECRET"]) delete env[k];
  write = spawn(process.execPath, ["--import", "tsx", path.join(import.meta.dirname, "../server/main.ts")], { env, stdio: "ignore" });
  for (let i = 0; i < 100 && !(await fetch(`${base}/healthz`).catch(() => null)); i++) await pause(100);
}, 20_000);
afterAll(() => {
  write?.kill();
});

interface Answer {
  isError?: boolean;
  content: { text: string }[];
  structuredContent: Record<string, any>;
}
async function agent(name: string, args: Record<string, unknown> = {}): Promise<Answer> {
  const r = await fetch(`${base}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const text = await r.text();
  const line = text.split("\n").find((l) => l.startsWith("data: {"));
  return JSON.parse(line ? line.slice(6) : text).result;
}

/** Someone's editor, open on the document. */
async function open(id: string) {
  const socket = new HocuspocusProviderWebsocket({ url: base.replace("http", "ws") + "/collab" });
  const document = new Y.Doc();
  let provider!: HocuspocusProvider;
  await new Promise<void>((done) => {
    provider = new HocuspocusProvider({ websocketProvider: socket, name: id, document, onSynced: () => done() });
    provider.attach();
  });
  return { document, close: () => (provider.destroy(), socket.destroy()) };
}

/** A comment of Camille's, as the editor writes it. */
async function comment(doc: Y.Doc, text: string): Promise<string> {
  const store = new YjsThreadStore("Camille", doc.getMap("threads"), new DefaultThreadStoreAuth("Camille", "editor"));
  return (await store.createThread({ initialComment: { body: [{ type: "paragraph", content: [{ type: "text", text, styles: {} }] }] } })).id;
}
const read = async (id: string) => (await agent("read_document", { document_id: id })).structuredContent;
const commentsOf = async (id: string) => (await agent("list_comments", { document_id: id })).structuredContent.comments;
const dateOf = async (id: string) => (await agent("list_documents")).structuredContent.documents.find((d: { document_id: string }) => d.document_id === id).updated_at as string;
const fileOf = (id: string) => readFile(path.join(dataDir, `${id}.ydoc`)).then((b) => b.toString("base64"));
/** Once nothing more is being saved. */
async function settled(id: string) {
  let date = "";
  for (let now = await dateOf(id); now !== date; now = await dateOf(id)) {
    date = now;
    await pause(1300);
  }
  return { date, file: await fileOf(id) };
}

/** A document with one comment and one suggestion, that nobody has open. */
async function make() {
  const made = await agent("create_document", { title: "Recette", markdown: "Une tarte aux pommes." });
  const id = made.structuredContent.document_id as string;
  await agent("suggest_edit", { document_id: id, block_id: made.structuredContent.block_ids[0], find: "pommes", replace: "poires" });
  const camille = await open(id);
  const thread = await comment(camille.document, "Plus court ?");
  await expect.poll(() => commentsOf(id), { timeout: 5000 }).toHaveLength(1);
  camille.close();
  return { id, thread };
}

const READERS = ["read_document", "list_comments", "list_suggestions"];

describe("an agent that only reads", () => {
  it("leaves the document's date and file as they were", async () => {
    const { id, thread } = await make();
    const before = await settled(id);
    expect((await read(id)).markdown).toContain("tarte");
    expect(await commentsOf(id)).toMatchObject([{ thread_id: thread, comments: [{ author: "Camille", text: "Plus court ?" }] }]);
    expect((await agent("list_suggestions", { document_id: id })).structuredContent.suggestions).toMatchObject([{ deleted: "pommes", inserted: "poires" }]);
    await pause(1300);
    expect({ date: await dateOf(id), file: await fileOf(id) }).toEqual(before);
  }, 20_000);

  it("sees what someone is writing right now, before it is saved", async () => {
    const { id } = await make();
    const before = await settled(id);
    const camille = await open(id);
    // She keeps typing: the server waits for a pause before it saves.
    let n = 0;
    const typing = setInterval(() => camille.document.getMap("meta").set("typing", n++), 100);
    try {
      camille.document.getMap("meta").set("title", "Recette de Nora");
      await comment(camille.document, "Et le sucre ?");
      await expect.poll(() => commentsOf(id), { timeout: 5000 }).toHaveLength(2);
      expect((await read(id)).title).toBe("Recette de Nora");
      expect(await fileOf(id)).toBe(before.file);
    } finally {
      clearInterval(typing);
      camille.close();
    }
    // The change itself is kept.
    await settled(id);
    expect((await read(id)).title).toBe("Recette de Nora");
  }, 20_000);

  it("says so when the document does not exist", async () => {
    for (const name of READERS) {
      const answer = await agent(name, { document_id: "none-none" });
      expect([name, answer.isError, answer.content[0]!.text]).toEqual([name, true, expect.stringContaining("No document with id")]);
    }
  });

  // The deletion stops halfway here, on a folder it may not empty: the file is still there, the text must not come back.
  it.skipIf(process.getuid?.() === 0)("no longer reads a document that is being erased", async () => {
    const { id } = await make();
    await settled(id);
    const folder = path.join(dataDir, "history");
    await chmod(folder, 0o500);
    try {
      const erase = await fetch(`${base}/internal/docs/${id}`, { method: "DELETE", headers: { "x-dada-internal-secret": "s3cret" } });
      expect(erase.status).toBe(500);
    } finally {
      await chmod(folder, 0o700);
    }
    expect(await fileOf(id)).not.toBe("");
    for (const name of READERS) {
      const answer = await agent(name, { document_id: id });
      expect([name, answer.isError, answer.content[0]!.text]).toEqual([name, true, expect.stringContaining("No document with id")]);
    }
  }, 20_000);
});

describe("an agent that writes", () => {
  it("still moves the date", async () => {
    const { id, thread } = await make();
    const before = await settled(id);
    await agent("reply_comment", { document_id: id, thread_id: thread, text: "C'est fait." });
    expect((await dateOf(id)) > before.date).toBe(true);
    expect((await commentsOf(id))[0].comments).toHaveLength(2);
  }, 20_000);
});
