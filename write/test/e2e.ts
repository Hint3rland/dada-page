/**
 * End-to-end check against a running Dada Write server, acting as the agent.
 * Run: npm run dev:server, then WRITE_URL=http://localhost:3002/mcp npx tsx test/e2e.ts
 */
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import assert from "node:assert/strict";

const url = process.env.WRITE_URL ?? "http://localhost:3002/mcp";
const client = new Client({ name: "dada-write-e2e", version: "0.0.1" });
await client.connect(new StreamableHTTPClientTransport(new URL(url)));

const call = async (name: string, args: Record<string, unknown>) => {
  const r = await client.callTool({ name, arguments: args });
  if (r.isError) throw new Error(`${name}: ${JSON.stringify(r.content)}`);
  return r.structuredContent as any;
};

const tools = (await client.listTools()).tools.map((t) => t.name);
console.log("tools:", tools.join(", "));

const created = await call("create_document", {
  title: "Test e2e",
  markdown: "## Intro\n\nPremier paragraphe.\n\n## Fin\n\nDernier paragraphe.",
});
console.log("created:", created.link);
let doc = await call("read_document", { document_id: created.document_id });
assert.equal(doc.title, "Test e2e");
assert.deepEqual(doc.outline.map((b: any) => b.text), ["Intro", "Premier paragraphe.", "Fin", "Dernier paragraphe."]);

const intro = doc.outline[0].id;
await call("add_content", { document_id: created.document_id, markdown: "- point A\n- point B", position: "after", after_block_id: intro });
doc = await call("read_document", { document_id: created.document_id });
assert.deepEqual(doc.outline.slice(0, 3).map((b: any) => b.text), ["Intro", "point A", "point B"]);

const premier = doc.outline.find((b: any) => b.text === "Premier paragraphe.").id;
await call("replace_block", { document_id: created.document_id, block_id: premier, markdown: "Paragraphe **réécrit**." });
const fin = doc.outline.find((b: any) => b.text === "Fin").id;
await call("delete_blocks", { document_id: created.document_id, block_ids: [fin] });
await call("rename_document", { document_id: created.document_id, title: "Test e2e (renommé)" });

doc = await call("read_document", { document_id: created.document_id });
assert.equal(doc.title, "Test e2e (renommé)");
assert.ok(doc.markdown.includes("Paragraphe **réécrit**."), doc.markdown);
assert.ok(!doc.outline.some((b: any) => b.text === "Fin"));
console.log(doc.markdown);

const bad = await client.callTool({ name: "replace_block", arguments: { document_id: created.document_id, block_id: "nope", markdown: "x" } });
assert.ok(bad.isError);

const page = await call("add_page", { document_id: created.document_id, title: "Annexe", markdown: "Texte de l'annexe." });
doc = await call("read_document", { document_id: created.document_id, page_id: page.page_id });
assert.deepEqual(doc.outline.map((b: any) => b.text), ["Texte de l'annexe."]);
assert.equal(doc.pages.length, 2);
await call("add_content", { document_id: created.document_id, page_id: page.page_id, markdown: "Suite." });
await call("rename_page", { document_id: created.document_id, page_id: page.page_id, title: "Annexe B" });
doc = await call("read_document", { document_id: created.document_id });
assert.ok(!doc.markdown.includes("annexe"), "first page untouched");
await call("delete_page", { document_id: created.document_id, page_id: page.page_id });

const list = await call("list_documents", {});
assert.ok(list.documents.some((d: any) => d.document_id === created.document_id));
console.log("all good");
await client.close();
