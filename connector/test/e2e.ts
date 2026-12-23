/**
 * End-to-end check against a running connector and artifact-server.
 * Run: CONNECTOR_URL=http://localhost:3001/mcp npx tsx test/e2e.ts
 */
import { Client } from "@modelcontextprotocol/client";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

const url = process.env.CONNECTOR_URL ?? "http://localhost:3001/mcp";
const client = new Client({ name: "open-base-e2e", version: "0.0.1" });
await client.connect(new StreamableHTTPClientTransport(new URL(url)));

const tools = await client.listTools();
console.log("tools:", tools.tools.map((t) => `${t.name}${(t as any)._meta?.ui ? " [ui]" : ""}`).join(", "));

const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Moodboard</title>
<style>body{font-family:system-ui;margin:0;padding:40px;background:#111;color:#fafafa}
.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:12px}.c{height:120px;border-radius:12px}</style></head>
<body><h1>Moodboard v1</h1><div class="grid"><div class="c" style="background:#e85d3a"></div>
<div class="c" style="background:#f2c14e"></div><div class="c" style="background:#2b6cb0"></div></div></body></html>`;

const first = await client.callTool({ name: "publish_page", arguments: { title: "Moodboard test", html, share_by_link: true } });
const v1 = first.structuredContent as any;
console.log("v1:", first.isError ? first.content : `${v1.name} v${v1.version_number} ${v1.access} ${v1.review_link}`);

const second = await client.callTool({
  name: "publish_page",
  arguments: { title: "Moodboard test", html: html.replace("v1", "v2"), page_id: v1.page_id },
});
const v2 = second.structuredContent as any;
console.log("v2:", second.isError ? second.content : `v${v2.version_number}, same page: ${v2.page_id === v1.page_id}, stable link: ${v2.stable_link}`);

const list = await client.callTool({ name: "list_pages", arguments: { limit: 5 } });
console.log("list:\n" + (list.content as any)[0].text);

const comments = await client.callTool({ name: "read_comments", arguments: { page_id: v1.page_id } });
console.log("comments:", (comments.content as any)[0].text);

const res = await client.readResource({ uri: "ui://open-base/decision-card.html" });
const c = res.contents[0] as any;
console.log("ui resource:", c.mimeType, `${Math.round(c.text.length / 1024)} KB`, JSON.stringify(c._meta));

console.log(JSON.stringify({ pageId: v1.page_id, versionId: v2.version_id }));
await client.close();
