/**
 * End-to-end check of the agent inbox (@Claude in comments) against a running connector and artifact-server.
 * Run: CONNECTOR_URL=http://localhost:3001/mcp ARTIFACT_SERVER_URL=... ARTIFACT_SERVER_TOKEN=... npx tsx test/e2e-inbox.ts
 */
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { ArtifactServerClient } from "../src/artifact-server.js";

const mcp = new Client({ name: "e2e-inbox", version: "0" });
await mcp.connect(
  new StreamableHTTPClientTransport(new URL(process.env.CONNECTOR_URL ?? "http://localhost:3001/mcp"), { requestInit: { headers: { "user-agent": "Claude-User e2e" } } }),
);
const as = new ArtifactServerClient({ baseUrl: process.env.ARTIFACT_SERVER_URL!, token: process.env.ARTIFACT_SERVER_TOKEN! });
const text = (r: any) => (r.content as any[])[0].text as string;

const page = await mcp.callTool({ name: "publish_page", arguments: { title: "Inbox test", html: "<!DOCTYPE html><h1 id='t'>Titre</h1><p>Texte</p>" } });
const pageId = (page.structuredContent as any).page_id;
const versionId = (page.structuredContent as any).version_id;
console.log("published", pageId);

// A person leaves two comments: one for the agent, one for a teammate.
for (const body of ["@Claude mets le titre en rouge", "@Léa tu valides ?"]) {
  await as.callTool("comment_create", { artifactId: pageId, versionId, body, idempotencyKey: crypto.randomUUID() });
}

const inbox = await mcp.callTool({ name: "check_inbox", arguments: {} });
console.log("check_inbox:\n" + text(inbox));
const item = (inbox.structuredContent as any).items[0];

console.log("answer:", text(await mcp.callTool({ name: "answer_comment", arguments: { page_id: pageId, thread_id: item.thread_id, reply: "Titre passé en rouge (version 2)." } })));
console.log("after:", text(await mcp.callTool({ name: "check_inbox", arguments: {} })));
const thread = await as.getThread(pageId, item.thread_id);
console.log("thread:", thread.thread.state, "|", thread.replies.map((r) => r.body).join(" | "));
await mcp.close();
