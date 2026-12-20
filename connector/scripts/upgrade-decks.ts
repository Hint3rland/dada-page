/**
 * Re-renders every deck in the library with the current Dada Deck viewer, so decks made before an
 * update look like new ones without anyone republishing them. Each deck gets a new version (old ones
 * stay in its history) and the "deck" tag. Decks already up to date are skipped.
 *
 *   npx tsx scripts/upgrade-decks.ts            # list what would change
 *   npx tsx scripts/upgrade-decks.ts --apply    # publish the new versions
 *
 * Uses the connector's own settings (ARTIFACT_SERVER_URL, ARTIFACT_SERVER_TOKEN, DECK_EDITOR_BASE or
 * OAUTH_ISSUER). In Docker: docker compose exec connector npx tsx scripts/upgrade-decks.ts --apply
 */
import { extractDeck, GENERATOR } from "../../deck/src/index.js";
import { ArtifactServerClient } from "../src/artifact-server.js";
import { publishDeck } from "../src/deck-tools.js";

const env = (k: string) => process.env[k]?.trim() || undefined;
const baseUrl = env("ARTIFACT_SERVER_URL");
const token = env("ARTIFACT_SERVER_TOKEN");
if (!baseUrl || !token) throw new Error("Set ARTIFACT_SERVER_URL and ARTIFACT_SERVER_TOKEN");
const issuer = env("OAUTH_ISSUER");
const editorBase = env("DECK_EDITOR_BASE") ?? (issuer ? `${issuer.replace(/\/$/, "")}/deck/` : undefined);
const apply = process.argv.includes("--apply");
const client = new ArtifactServerClient({ baseUrl, token });

/** Pages made by this version of the renderer carry its name in <meta name="generator">. */
const isCurrent = (html: string) => html.includes(`<meta name="generator" content="${GENERATOR}">`);

// Every page the service key can see, page after page (artifact_list returns at most 100 at a time).
const pages: { pageId: string; name: string }[] = [];
for (let cursor: string | null = null, n = 0; n < 200; n++) {
  const out: any = await client.callTool("artifact_list", { limit: 100, cursor });
  for (const a of out.artifacts ?? []) pages.push({ pageId: a.id, name: a.name });
  cursor = out.nextCursor ?? null;
  if (!cursor) break;
}
console.log(`${pages.length} page(s) seen`);
let changed = 0;
for (const p of pages) {
  let page;
  try { page = await client.readPage(p.pageId); } catch (e) { console.log(`skip ${p.pageId}: ${(e as Error).message}`); continue; }
  const deck = extractDeck(page.text);
  if (!deck) continue;
  const tagged = page.tags.some((t: any) => (typeof t === "string" ? t : t?.name ?? t?.value) === "deck");
  if (isCurrent(page.text) && tagged) { console.log(`ok    ${p.pageId}  ${p.name}`); continue; }
  changed++;
  if (!apply) { console.log(`would ${p.pageId}  ${p.name}`); continue; }
  try {
    const r = await publishDeck(client, p.pageId, deck, editorBase);
    console.log(`done  ${p.pageId}  ${p.name}  -> version ${r.versionNumber}`);
  } catch (e) {
    console.log(`FAIL  ${p.pageId}  ${p.name}: ${(e as Error).message}`);
  }
}
console.log(`${changed} deck(s) ${apply ? "upgraded" : "to upgrade (run with --apply)"}`);
