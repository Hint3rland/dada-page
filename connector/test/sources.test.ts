import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { existsSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ArtifactServerClient } from "../src/artifact-server.js";
import { createServer } from "../src/server.js";
import { SourceClient } from "../src/source-tools.js";

const CORE = new URL("../../core/", import.meta.url);
const withCore = existsSync(new URL("node_modules/express", CORE));
const load = (file: string): Promise<any> => import(new URL(`src/${file}`, CORE).href);

describe.skipIf(!withCore)("linked Drive files and notes, against core", () => {
  let close: () => void;
  const clients: Client[] = [];
  let base = "";

  const mcpFor = async (user: string) => {
    const sources = new SourceClient(`${base}/id`, { internalSecret: "s3cret", user });
    const server = createServer({ client: {} as ArtifactServerClient, sources });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(a);
    const c = new Client({ name: "test", version: "0" });
    await c.connect(b);
    clients.push(c);
    return async (name: string, args: Record<string, unknown>) => {
      const r = (await c.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean; structuredContent?: any };
      if (r.isError) throw new Error(r.content[0]!.text);
      return r;
    };
  };

  beforeAll(async () => {
    process.env.DADA_CLOUD_JOBS = "off";
    const [{ createApp }, { loadConfig }, { Store }] = await Promise.all([load("app.ts"), load("config.ts"), load("db.ts")]);
    const config = loadConfig({ DADA_PUBLIC_URL: "http://localhost:4997", DADA_DATA_DIR: ":memory:", DADA_INTERNAL_SECRET: "s3cret" });
    const store = new Store(":memory:");
    const ws = store.createWorkspace("Studio", "selfhost");
    const lea = store.createUser("lea@example.com", "Léa", "lea-password-1");
    store.addMember(ws.id, lea.id, "owner");
    store.addMember(ws.id, store.createUser("sam@example.com", "Sam").id, "member");
    const { app } = await createApp(config, store, { ai: null, driveApp: null });
    const server = app.listen(0);
    await new Promise((r) => server.once("listening", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    close = () => server.close();
    // Léa makes a key and her Obsidian plugin sends a note.
    const cookie = `dada_session=${store.createSession(lea.id)}`;
    const made = await (await fetch(`${base}/id/connections/obsidian`, { method: "POST", headers: { cookie, "content-type": "application/x-www-form-urlencoded" }, body: "name=Coffre" })).text();
    const key = /value="(dpo_[^"]+)"/.exec(made)![1]!;
    const r = await fetch(`${base}/id/api/obsidian/notes`, {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify({ vault: "Coffre", notes: [{ path: "Projets/Nuit Blanche.md", content: "Repérage du parc à minuit. #lumière", mtime: Date.now() }] }),
    });
    expect(r.status).toBe(200);
  });
  afterAll(() => close());

  it("finds and reads the person's notes, and only theirs", async () => {
    const call = await mcpFor("lea@example.com");
    const linked = await call("search_sources", {});
    expect(linked.content[0]!.text).toContain("Obsidian Coffre (active, 1 files to find)");
    const found = await call("search_sources", { q: "minuit" });
    expect(found.content[0]!.text).toContain("Nuit Blanche [Obsidian, Projets/Nuit Blanche.md]");
    const id = found.structuredContent.results[0].id;
    const read = await call("read_source", { id });
    expect(read.content[0]!.text).toContain("Repérage du parc à minuit.");

    const sam = await mcpFor("sam@example.com");
    expect((await sam("search_sources", { q: "minuit" })).content[0]!.text).toContain("Nothing found");
    expect((await sam("search_sources", {})).content[0]!.text).toContain("Nothing linked");
    await expect(sam("read_source", { id })).rejects.toThrow("pas à vous");
  });
});
