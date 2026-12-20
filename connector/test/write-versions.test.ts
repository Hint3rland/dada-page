import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { McpServer, type CallToolResult } from "@modelcontextprotocol/server";
import { describe, expect, it } from "vitest";
import { WriteBridge } from "../src/write-bridge.js";

/** A Write stand-in: one document with two pages. */
class FakeWrite extends WriteBridge {
  calls: string[] = [];
  constructor() {
    super(new URL("http://write.invalid/mcp"));
  }
  override async call(name: string, args: Record<string, unknown>): Promise<CallToolResult> {
    this.calls.push(name);
    if (name === "read_document") {
      const page = args.page_id === "p2" ? { id: "p2", title: "Annexe" } : { id: "p1", title: "Page 1" };
      return {
        content: [{ type: "text", text: "…" }],
        structuredContent: { title: "Note", pages: [{ id: "p1", title: "Page 1" }, { id: "p2", title: "Annexe" }], page, markdown: page.id === "p1" ? "Bonjour" : "Budget" },
      };
    }
    return { content: [{ type: "text", text: "done" }], structuredContent: { document_id: "doc_1" } };
  }
}

describe("Write edits are kept as versions", () => {
  it("snapshots every page after an edit, not after a read", async () => {
    const bridge = new FakeWrite();
    const saved: { id: string; md: string }[] = [];
    const server = new McpServer({ name: "t", version: "0" });
    const tool = { inputSchema: { type: "object", properties: { document_id: { type: "string" } } } };
    bridge.register(server, [{ name: "add_content", ...tool }, { name: "read_document", ...tool }], {}, async (id) => {
      const snap = await bridge.snapshot(id, {});
      saved.push({ id, md: snap!.markdown });
    });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(a);
    const c = new Client({ name: "c", version: "0" });
    await c.connect(b);
    await c.callTool({ name: "read_document", arguments: { document_id: "doc_1" } });
    expect(saved).toHaveLength(0);
    await c.callTool({ name: "add_content", arguments: { document_id: "doc_1" } });
    expect(saved).toEqual([{ id: "doc_1", md: "# Note\n\n## Page 1\n\nBonjour\n\n## Annexe\n\nBudget\n" }]);
  });
});

describe("New documents are filed in their project", () => {
  it("files the document, keeps folder and task_id away from Write, and puts it on the board", async () => {
    const bridge = new FakeWrite();
    const sent: Record<string, unknown>[] = [];
    const orig = bridge.call.bind(bridge);
    bridge.call = async (name: string, args: Record<string, unknown>) => {
      sent.push(args);
      return orig(name, args);
    };
    const filed: Record<string, unknown>[] = [];
    const board: string[] = [];
    const library = {
      fileItem: async (i: Record<string, unknown>) => {
        filed.push(i);
        return { path: ["Aube", "Écriture"] };
      },
      core: async (method: string, path: string) => {
        board.push(`${method} ${path}`);
        if (path === "/projects") return { projects: [{ id: "fld_1", name: "Aube" }] };
        if (path === "/projects/fld_1/tasks") return { task: { id: "tsk_1", title: "Note" }, existed: false };
        return {};
      },
    } as unknown as import("../src/library.js").LibraryClient;
    const server = new McpServer({ name: "t", version: "0" });
    bridge.register(server, [{ name: "create_document", inputSchema: { type: "object", properties: { title: { type: "string" } } } }], {}, undefined, library);
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(a);
    const c = new Client({ name: "c", version: "0" });
    await c.connect(b);
    const listed = (await c.listTools()).tools[0]!;
    expect(listed.inputSchema.properties).toHaveProperty("folder");
    const r = await c.callTool({ name: "create_document", arguments: { title: "Note", folder: "Aube/Écriture" } });
    expect(sent[0]).toEqual({ title: "Note" });
    expect(filed[0]).toMatchObject({ kind: "write", ref: "doc_1", folder: "Aube/Écriture" });
    expect(board).toContain("POST /projects/fld_1/tasks");
    expect((r.content as { text: string }[])[0]!.text).toContain("Filed in Aube / Écriture");
  });
});
