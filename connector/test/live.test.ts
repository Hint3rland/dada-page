import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { existsSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ArtifactServerClient } from "../src/artifact-server.js";
import { LibraryClient } from "../src/library.js";
import { createServer } from "../src/server.js";
// The real core, in this process (when its packages are installed next door). Loaded by path so this
// package's type check does not reach into core.
const CORE = new URL("../../core/", import.meta.url);
const withCore = existsSync(new URL("node_modules/express", CORE));
const load = (file: string): Promise<any> => import(new URL(`src/${file}`, CORE).href);

describe.skipIf(!withCore)("living page tools, against core", () => {
  let close: () => void;
  let mcp: Client;
  let base = "";
  let leaCookie = "";

  beforeAll(async () => {
    const [{ createApp }, { loadConfig }, { Store }] = await Promise.all([load("app.ts"), load("config.ts"), load("db.ts")]);
    const config = loadConfig({ DADA_PUBLIC_URL: "http://localhost:4995", DADA_DATA_DIR: ":memory:", DADA_INTERNAL_SECRET: "s3cret" });
    const store = new Store(":memory:");
    const ws = store.createWorkspace("Studio", "selfhost");
    const lea = store.createUser("lea@example.com", "Léa", "lea-password-1");
    store.addMember(ws.id, lea.id, "owner");
    leaCookie = `dada_session=${store.createSession(lea.id)}`;
    const { app } = await createApp(config, store, { ai: null });
    const server = app.listen(0);
    await new Promise((r) => server.once("listening", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    close = () => server.close();
    const library = new LibraryClient(`${base}/id`, { internalSecret: "s3cret", user: "lea@example.com" });
    const mcpServer = createServer({ client: {} as ArtifactServerClient, library });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await mcpServer.connect(a);
    mcp = new Client({ name: "test", version: "0" });
    await mcp.connect(b);
  });
  afterAll(() => close());

  const page = (method: string, path: string, body?: unknown) =>
    fetch(`${base}/id/api/live/pages/poll${path}`, {
      method,
      headers: { "content-type": "application/json", cookie: leaCookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    }).then((r) => r.json() as Promise<any>);
  const text = (r: unknown) => ((r as { content: { text: string }[] }).content[0]!.text);

  it("reads what the page saved, changes it, and answers its question", async () => {
    await page("PUT", "/consent", { capabilities: ["data", "agent"] });
    await page("PUT", "/data", { key: "vote", value: "jeudi", scope: "mine" });
    const asked = await page("POST", "/requests", { text: "Ajoute samedi" });

    const read = await mcp.callTool({ name: "read_page_data", arguments: { page_id: "poll" } });
    expect(text(read)).toContain('vote (mine of Léa) = "jeudi"');
    expect(text(read)).toContain(`request_id ${asked.id}`);

    const inbox = await mcp.callTool({ name: "check_page_requests", arguments: {} });
    expect(text(inbox)).toContain('"Ajoute samedi"');

    const write = await mcp.callTool({ name: "write_page_data", arguments: { page_id: "poll", key: "options", value: ["jeudi", "samedi"] } });
    expect(write.isError).toBeFalsy();
    const options = (await page("GET", "/data?prefix=options")).items[0];
    expect(options).toMatchObject({ value: ["jeudi", "samedi"], updated_by: { agent: true } });

    await mcp.callTool({ name: "answer_page_request", arguments: { request_id: asked.id, answer: "Fait." } });
    expect((await page("GET", "/requests")).requests[0]).toMatchObject({ status: "answered", answer: "Fait." });
    expect(text(await mcp.callTool({ name: "check_page_requests", arguments: {} }))).toBe("No question waiting.");

    const del = await mcp.callTool({ name: "write_page_data", arguments: { page_id: "poll", key: "options", delete: true } });
    expect(text(del)).toBe('Deleted "options".');
  });
});
