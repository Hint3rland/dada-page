import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { TasksClientExtension } from "@modelcontextprotocol/client/ext/tasks";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { describe, expect, it } from "vitest";
import type { ArtifactServerClient } from "../src/artifact-server.js";
import type { LibraryClient } from "../src/library.js";
import { createServer } from "../src/server.js";

/** A core that exports a Doc as Markdown and a project as a .zip (slowly). */
function connector(user = "camille@example.com") {
  const lib = {
    link: (p: string) => `https://dada.example${p}`,
    core: async (method: string, path: string) => {
      if (path === "/export/doc_1") return { kind: "write", title: "Note d'intention", formats: [{ format: "docx" }, { format: "pdf" }, { format: "md" }], page: "/id/export/doc_1" };
      if (path === "/export/fld_1") return { kind: "folder", title: "Nuit Blanche", formats: [{ format: "zip" }], page: "/id/export/fld_1" };
      if (path.startsWith("/export/")) throw new Error("Not found.");
      return {};
    },
    raw: async (path: string) => {
      if (path === "/export/doc_1/md") return new Response("# Note d'intention\n\nUn court métrage.", { headers: { "content-type": "text/markdown; charset=utf-8", "content-disposition": "attachment; filename*=UTF-8''Note%20d'intention.md" } });
      if (path === "/export/fld_1/zip") {
        await new Promise((r) => setTimeout(r, 50));
        const zip = new Uint8Array(1_200_000).fill(7);
        return new Response(zip, { headers: { "content-type": "application/zip", "content-length": String(zip.length), "content-disposition": 'attachment; filename="Nuit Blanche.zip"' } });
      }
      return new Response("", { status: 404 });
    },
    tree: async () => ({ folders: [], items: [] }),
  } as unknown as LibraryClient;
  const handler = createMcpHandler(() => createServer({ client: {} as ArtifactServerClient, library: lib, caller: { user } }));
  const fetchLike = (url: string | URL, init?: RequestInit) => handler.fetch(new Request(url, init));
  return () => new StreamableHTTPClientTransport(new URL("http://connector.test/mcp"), { fetch: fetchLike });
}

describe("export_file", () => {
  it("gives a Markdown file with its content and a download link", async () => {
    const client = new Client({ name: "test", version: "0" });
    await client.connect(connector()());
    const r = (await client.callTool({ name: "export_file", arguments: { id: "doc_1", format: "md" } })) as any;
    expect(r.isError).toBeFalsy();
    expect(r.structuredContent).toMatchObject({ file_name: "Note d'intention.md", format: "md", download_link: "https://dada.example/id/export/doc_1/md" });
    expect(r.content.find((c: any) => c.type === "resource_link").uri).toBe("https://dada.example/id/export/doc_1/md");
    expect(r.content.find((c: any) => c.type === "resource").resource.text).toContain("Un court métrage");
  });

  it("refuses a format the item does not have", async () => {
    const client = new Client({ name: "test", version: "0" });
    await client.connect(connector()());
    const r = (await client.callTool({ name: "export_file", arguments: { id: "doc_1", format: "xlsx" } })) as any;
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toContain("exports as docx, pdf, md");
  });

  it.each(["legacy", "auto"] as const)("shows a progress bar when the app asks for one (%s)", async (mode) => {
    const client = new Client({ name: "test", version: "0" }, { versionNegotiation: { mode } });
    await client.connect(connector()());
    const seen: { progress: number; total?: number; message?: string }[] = [];
    const r = (await client.callTool({ name: "export_file", arguments: { id: "fld_1", format: "zip" } }, { onprogress: (p) => void seen.push(p) })) as any;
    expect(r.structuredContent.bytes).toBe(1_200_000);
    expect(seen.length).toBeGreaterThanOrEqual(3);
    expect(seen[0]!.message).toBe("Préparation de l'export");
    expect(seen.at(-1)).toMatchObject({ progress: 3, total: 3, message: "Prêt" });
    // A binary file is not put in the answer: the link only.
    expect(r.content.some((c: any) => c.type === "resource")).toBe(false);
  });

  it("runs as a task the app follows, when the app speaks the tasks extension", async () => {
    const transport = connector();
    const tasks = new TasksClientExtension();
    const client = new Client({ name: "test", version: "0" }, { extensions: [tasks], versionNegotiation: { mode: "auto" } });
    await client.connect(transport());
    expect(client.getNegotiatedProtocolVersion()).toBe("2026-07-28");
    const out = await tasks.callTool({ name: "export_file", arguments: { id: "fld_1", format: "zip" } });
    expect(out.kind).toBe("task");
    if (out.kind !== "task") return;
    const done = await tasks.waitFor(out.task.taskId, { pollIntervalMs: 20 });
    expect(done.status).toBe("completed");
    const result = (done as any).result;
    expect(result.structuredContent).toMatchObject({ file_name: "Nuit Blanche.zip", bytes: 1_200_000 });

    // Someone else cannot read that task.
    const other = new TasksClientExtension();
    const nora = new Client({ name: "test", version: "0" }, { extensions: [other], versionNegotiation: { mode: "auto" } });
    const noraTransport = connector("nora@example.com");
    await nora.connect(noraTransport());
    await expect(other.get(out.task.taskId)).rejects.toThrow(/not found/i);
  });
});
