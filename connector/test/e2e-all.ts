/**
 * End-to-end check of skills, Dada Write and report_bug against a running connector.
 * Run: CONNECTOR_URL=http://localhost:3001/mcp npx tsx test/e2e-all.ts
 */
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { SkillsClient } from "@modelcontextprotocol/client/ext/skills";
const client = new Client({ name: "e2e", version: "0" });
await client.connect(new StreamableHTTPClientTransport(new URL(process.env.CONNECTOR_URL ?? "http://localhost:3001/mcp"), { requestInit: { headers: { "user-agent": "Claude-User test" } } }));
console.log("tools:", (await client.listTools()).tools.map((t) => t.name).join(", "));
const skills = new SkillsClient(client);
console.log("skills:", (await skills.list()).skills.map((s) => s.uri).join(", "));
const doc = await client.callTool({ name: "create_document", arguments: { title: "Brief test", markdown: "## Idée\n\nUn court texte." } });
console.log("create_document:", (doc.content as any)[0].text);
const id = (doc.structuredContent as any).document_id;
const read = await client.callTool({ name: "read_document", arguments: { document_id: id } });
console.log("read_document:", (read.content as any)[0].text.split("\n").slice(0, 6).join(" | "));
const g = await client.callTool({ name: "read_guide", arguments: { name: "dada-pages" } });
console.log("read_guide:", (g.content as any)[0].text.slice(0, 60));
const b = await client.callTool({ name: "report_bug", arguments: { summary: "test report from e2e", what_happened: "Checking the bug tool works.", severity: "minor" } });
console.log("report_bug:", (b.content as any)[0].text);
console.log("instructions:", client.getInstructions()?.slice(0, 200));
await client.close();
