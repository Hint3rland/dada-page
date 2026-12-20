/**
 * End-to-end check of the Dada Deck tools against a running connector and artifact-server.
 * Run: CONNECTOR_URL=http://localhost:3001/mcp ARTIFACT_SERVER_URL=... ARTIFACT_SERVER_TOKEN=... npx tsx test/e2e-deck.ts
 */
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { ArtifactServerClient } from "../src/artifact-server.js";
import { demo } from "../../deck/examples/demo.js";

const client = new Client({ name: "dada-deck-e2e", version: "0.0.1" });
await client.connect(new StreamableHTTPClientTransport(new URL(process.env.CONNECTOR_URL ?? "http://localhost:3001/mcp")));
const tools = await client.listTools();
console.log("tools:", tools.tools.map((t) => `${t.name}${(t as any)._meta?.ui ? " [ui]" : ""}`).join(", "));

const created = await client.callTool({ name: "create_deck", arguments: { deck: demo, share_by_link: true } });
if (created.isError) throw new Error(JSON.stringify(created.content));
const v1 = created.structuredContent as any;
console.log(`create_deck: "${v1.name}" v${v1.version_number}, ${v1.slide_count} slides, ${v1.access}\n  review: ${v1.review_link}`);

// A reviewer pins a comment on the "chiffre" slide, as the review page would.
const as = new ArtifactServerClient({ baseUrl: process.env.ARTIFACT_SERVER_URL!, token: process.env.ARTIFACT_SERVER_TOKEN! });
await as.callTool("comment_create", {
  artifactId: v1.page_id,
  versionId: v1.version_id,
  idempotencyKey: crypto.randomUUID(),
  body: "Plutôt « 2 clics » : un pour ouvrir, un pour présenter.",
  anchor: { htmlAnchor: { selector: "#slide-chiffre > section > div > div.value", tagName: "div", text: "1 clic" }, originalText: "1 clic" },
});
await as.callTool("comment_create", { artifactId: v1.page_id, versionId: v1.version_id, idempotencyKey: crypto.randomUUID(), body: "Essayer le thème nuit ?" });

const read = await client.callTool({ name: "read_deck", arguments: { deck_id: v1.page_id } });
console.log("read_deck:\n" + (read.content as any)[0].text);

const edited = await client.callTool({
  name: "edit_deck",
  arguments: {
    deck_id: v1.page_id,
    edits: [
      { op: "update_slide", id: "chiffre", fields: { value: "2 clics", label: "Un pour ouvrir le lien, un pour présenter. Flèches du clavier, notes avec N." } },
      { op: "insert_slide", after: "chiffre", slide: { id: "partage", layout: "bullets", kicker: "Partager", title: "Un lien, pour l'équipe ou pour tout le monde.", bullets: ["Lien réservé aux membres", "Ou lien public", "Export PDF depuis le navigateur"] } },
    ],
  },
});
if (edited.isError) throw new Error(JSON.stringify(edited.content));
const v2 = edited.structuredContent as any;
console.log(`edit_deck: v${v2.version_number}, same deck: ${v2.page_id === v1.page_id}, ${v2.slide_count} slides`);

const bad = await client.callTool({ name: "edit_deck", arguments: { deck_id: v1.page_id, edits: [{ op: "delete_slide", id: "nope" }] } });
console.log("bad edit:", bad.isError, (bad.content as any)[0].text);
console.log(JSON.stringify({ deck_id: v1.page_id, v1: v1.version_id, v2: v2.version_id, review: v2.review_link }));
await client.close();
