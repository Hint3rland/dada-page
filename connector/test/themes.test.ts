import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import type { McpServer } from "@modelcontextprotocol/server";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../../core/src/app.ts";
import { loadConfig } from "../../core/src/config.ts";
import { Store } from "../../core/src/db.ts";
import { extractDeck } from "../../deck/src/index.js";
import type { ArtifactServerClient } from "../src/artifact-server.js";
import { LibraryClient } from "../src/library.js";
import express from "express";
import { mountDeckEditor } from "../src/deck-editor.js";
import { createServer } from "../src/server.js";
import { deckAssets, setThemeFilesBase, ThemeClient } from "../src/themes.js";

/**
 * The theme tools against a real core (in memory), with a stand-in for artifact-server
 * that keeps what was published.
 */

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 7, 7, 7]);

async function connect(server: McpServer) {
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client({ name: "test", version: "0" });
  await client.connect(b);
  return client;
}
const text = (r: unknown) => (r as { content: { text: string }[] }).content[0]!.text;
const data = (r: unknown) => (r as { structuredContent: any }).structuredContent;

describe("team themes through the connector", () => {
  const config = loadConfig({ DADA_PUBLIC_URL: "http://localhost:4996", DADA_DATA_DIR: ":memory:", DADA_INTERNAL_SECRET: "s3cret" });
  const store = new Store(":memory:");
  let base = "";
  let close: () => void;
  let cookie = "";
  const published: { title: string; html: string; pageId?: string }[] = [];
  const pages = new Map<string, string>();
  const artifacts = {
    publishHtml: async (input: { title: string; html: string; pageId?: string }) => {
      published.push(input);
      const pageId = input.pageId ?? `art_${String(published.length).padStart(8, "0")}`;
      pages.set(pageId, input.html);
      return { pageId, versionId: `v${published.length}`, versionNumber: published.length, name: input.title, access: "workspace", links: { review: `https://pages.example.com/r/${pageId}`, artifact: "a", version: "v" } };
    },
    readPage: async (id: string) => ({ text: pages.get(id)!, versionId: "v", name: "x" }),
    addTag: async () => {},
    listComments: async () => [],
  } as unknown as ArtifactServerClient;

  beforeAll(async () => {
    const ws = store.createWorkspace("Studio", "selfhost");
    const owner = store.createUser("owner@example.com", "Owner", "owner-password");
    store.addMember(ws.id, owner.id, "owner");
    cookie = `dada_session=${store.createSession(owner.id)}`;
    // The connector's deck editor, which core calls for /id/deck/<id>.
    const editor = express();
    mountDeckEditor(editor, { internalSecret: "s3cret", clientFor: () => artifacts });
    const editorServer = editor.listen(0);
    await new Promise((r) => editorServer.once("listening", r));
    (config as { connectorInternalUrl: string }).connectorInternalUrl = `http://127.0.0.1:${(editorServer.address() as AddressInfo).port}`;
    const { app } = await createApp(config, store);
    const server = app.listen(0);
    await new Promise((r) => server.once("listening", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    close = () => {
      server.close();
      editorServer.close();
    };
    setThemeFilesBase(`${base}/id`);
  });
  afterAll(() => close());

  const mcp = () => {
    const auth = { internalSecret: "s3cret" };
    return connect(createServer({ client: artifacts, library: new LibraryClient(`${base}/id`, auth), themes: new ThemeClient(`${base}/id`, auth) }));
  };
  const asAdmin = (method: string, path: string, body: unknown) =>
    fetch(`${base}/id/api/themes${path}`, { method, headers: { "content-type": "application/json", cookie, origin: base }, body: JSON.stringify(body) }).then((r) => r.json() as Promise<any>);

  it("lets the agent make a theme, add a logo, and dress a deck in it", async () => {
    const client = await mcp();
    const names = (await client.listTools()).tools.map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(["list_themes", "read_theme", "save_theme", "add_theme_file"]));
    expect(client.getInstructions()).toContain("list_themes");

    const made = await client.callTool({ name: "save_theme", arguments: { name: "Client A", based_on: "papier", spec: { colors: { accent: "#FF5500" }, guidance: "Un seul chiffre en accent par slide." } } });
    expect(made.isError).toBeFalsy();
    expect(text(made)).toContain("draft");
    const id = data(made).id as string;

    const logo = await client.callTool({ name: "add_theme_file", arguments: { data_base64: Buffer.from(PNG).toString("base64"), theme: id, use_as: "logo" } });
    expect(text(logo)).toContain("version 2");

    // A test deck in the draft theme: frozen at version 2, logo embedded in the page.
    const deck = await client.callTool({ name: "create_deck", arguments: { deck: { title: "Essai", theme: "Client A", slides: [{ layout: "title", title: "Essai" }] } } });
    expect(deck.isError).toBeFalsy();
    const html = published.at(-1)!.html;
    expect(html).toContain("--accent:#FF5500");
    expect(html).toMatch(/class="brand" data-place="bottom-right" src="data:image\/png;base64,/);
    expect(extractDeck(html)?.theme_data).toMatchObject({ id, version: 2 });

    // The agent cannot approve or apply it.
    const listing = text(await client.callTool({ name: "list_themes", arguments: {} }));
    expect(listing).toContain('"Client A"');
    expect(listing).toContain("Team theme: Dada Clair.");
  });

  it("uses the project's theme by itself once an admin chose it, and keeps old decks as they were", async () => {
    const client = await mcp();
    const id = ((await (await fetch(`${base}/id/api/themes/Client%20A`, { headers: { "x-dada-internal-secret": "s3cret" } })).json()) as any).id as string;
    await client.callTool({ name: "create_folder", arguments: { path: "Client A/Pitch" } });
    const tree = (await (await fetch(`${base}/id/api/library/tree`, { headers: { "x-dada-internal-secret": "s3cret" } })).json()) as any;
    const project = tree.folders.find((f: any) => f.title === "Client A");
    expect((await asAdmin("POST", `/${id}/approve`, {})).status).toBe("approved");
    expect((await asAdmin("PUT", "/assign", { folder_id: project.id, theme_id: id })).folders).toHaveLength(1);

    await client.callTool({ name: "create_deck", arguments: { deck: { title: "Pitch", slides: [{ layout: "title", title: "Pitch" }] }, folder: "Client A/Pitch" } });
    const pitch = published.at(-1)!;
    expect(extractDeck(pitch.html)?.theme).toBe(id);
    const elsewhere = await client.callTool({ name: "create_deck", arguments: { deck: { title: "Interne", slides: [{ layout: "title", title: "Interne" }] } } });
    expect(extractDeck(published.at(-1)!.html)?.theme).toBe("clair");
    expect(elsewhere.isError).toBeFalsy();

    // The agent can no longer change the approved theme; it may switch a deck to a built-in one.
    const refused = await client.callTool({ name: "save_theme", arguments: { theme: id, spec: { colors: { accent: "#000000" } } } });
    expect(refused.isError).toBe(true);
    expect(text(refused)).toMatch(/approved/);
    const deckId = data(elsewhere).deck_id as string;
    // With a library, an agent's edit is a proposal: a person confirms it, then the agent publishes it.
    const proposed = await client.callTool({ name: "edit_deck", arguments: { deck_id: deckId, edits: [{ op: "set_deck", theme: "Client A" }] } });
    expect(proposed.isError, JSON.stringify(proposed.content)).toBeFalsy();
    const pid = data(proposed).proposal_id as string;
    const p = await new LibraryClient(`${base}/id`, { internalSecret: "s3cret" }).core<{ content: string }>("GET", `/proposals/${pid}`);
    expect((JSON.parse(p.content) as { theme_data?: { name?: string } }).theme_data?.name).toBe("Client A");
  });

  it("offers people the new theme on a deck, and keeps it hidden once they say no", async () => {
    const id = ((await (await fetch(`${base}/id/api/themes/Client%20A`, { headers: { "x-dada-internal-secret": "s3cret" } })).json()) as any).id as string;
    const first = published.findIndex((p) => p.title === "Pitch");
    const pitch = published[first]!.pageId ?? `art_${String(first + 1).padStart(8, "0")}`;
    const asPerson = (method: string, path: string, body?: unknown) =>
      fetch(`${base}${path}`, { method, headers: { "content-type": "application/json", cookie, origin: config.publicUrl }, body: body ? JSON.stringify(body) : undefined });
    const open = async () => (await asPerson("GET", `/id/deck/${pitch}`)).text();

    expect(await open()).not.toContain("dada-theme-offer");
    // An admin changes the approved theme in the app: version 3.
    expect((await asAdmin("PATCH", `/${id}`, { spec: { colors: { accent: "#0055FF" } } })).version).toBe(3);
    const html = await open();
    expect(html).toContain("dada-theme-offer");
    expect(html).toContain("a changé (version 2 → 3)");
    expect(await (await asPerson("GET", `/id/deck/${pitch}/theme`)).json()).toMatchObject({ offer: { kind: "newer", to: { version: 3 } }, dismissed: false });

    // "Mettre à jour": a new version of the deck, in the new theme.
    const updated = await asPerson("POST", `/id/deck/${pitch}/theme`, { from: id });
    expect(updated.status, await updated.clone().text()).toBe(200);
    const after = published.at(-1)!;
    expect(after.pageId).toBe(pitch);
    expect(extractDeck(after.html)?.theme_data).toMatchObject({ id, version: 3 });
    expect(after.html).toContain("--accent:#0055FF");
    expect(await open()).not.toContain("dada-theme-offer");

    // "Ne plus me le proposer": hidden for this person and deck, listed in Settings > Themes.
    await asAdmin("PATCH", `/${id}`, { spec: { colors: { accent: "#0066FF" } } });
    expect(await open()).toContain("dada-theme-offer");
    expect((await asPerson("POST", `/id/deck/${pitch}/theme/dismiss`)).status).toBe(200);
    expect(await open()).not.toContain("dada-theme-offer");
    const settings = await (await asPerson("GET", "/id/settings/themes")).text();
    expect(settings).toContain("Mises à jour masquées");
    expect(settings).toContain("Proposer à nouveau");
    // Without a session or from another site: refused.
    expect((await fetch(`${base}/id/deck/${pitch}/theme`, { method: "POST" })).status).toBe(401);
  });

  it("never opens an address written in a deck: theme files come from core only", async () => {
    let opened = 0;
    const elsewhere = express().get(/.*/, (_req, res) => void (opened++, res.type("png").send(Buffer.from(PNG)))).listen(0);
    await new Promise((r) => elsewhere.once("listening", r));
    const url = `http://127.0.0.1:${(elsewhere.address() as AddressInfo).port}/theme-files/${"a".repeat(40)}.png`;
    const deck = { title: "x", slides: [], theme_data: { id: "t", name: "t", version: 1, spec: { logo: { url }, fonts: {} } } } as never;
    try {
      expect(await deckAssets(deck)).toEqual({});
      setThemeFilesBase(undefined);
      expect(await deckAssets(deck)).toEqual({});
      expect(opened).toBe(0);
    } finally {
      setThemeFilesBase(`${base}/id`);
      elsewhere.close();
    }
  });

  it("dresses Web pages in the project's theme and offers its updates", async () => {
    const client = await mcp();
    const id = ((await (await fetch(`${base}/id/api/themes/Client%20A`, { headers: { "x-dada-internal-secret": "s3cret" } })).json()) as any).id as string;
    const before = ((await (await fetch(`${base}/id/api/themes/${id}`, { headers: { "x-dada-internal-secret": "s3cret" } })).json()) as any).version as number;
    const r = await client.callTool({
      name: "publish_page",
      arguments: { title: "Accueil", html: "<!doctype html><html><head><title>A</title><style>h1{color:var(--theme-accent)}</style></head><body><h1>Bonjour</h1></body></html>", folder: "Client A/Pitch" },
    });
    expect(r.isError, JSON.stringify(r.content)).toBeFalsy();
    const pageId = data(r).page_id as string;
    const html = published.at(-1)!.html;
    expect(html).toMatch(new RegExp(`<head>\\s*<style id="dada-theme" data-theme="${id}" data-version="${before}">`));
    expect(html.indexOf('id="dada-theme"')).toBeLessThan(html.indexOf("h1{color"));
    expect(html).toContain("--theme-accent:");
    // Outside the brand when asked.
    await client.callTool({ name: "publish_page", arguments: { title: "Libre", html: '<html><head><meta name="dada-theme" content="none"></head><body>x</body></html>' } });
    expect(published.at(-1)!.html).not.toContain('id="dada-theme"');

    const asPerson = (method: string, path: string, body?: unknown) =>
      fetch(`${base}${path}`, { method, headers: { "content-type": "application/json", cookie, origin: config.publicUrl }, body: body ? JSON.stringify(body) : undefined });
    expect(await (await asPerson("GET", `/id/page/${pageId}/theme`)).json()).toMatchObject({ current: { id, version: before }, offer: null });
    await asAdmin("PATCH", `/${id}`, { spec: { colors: { accent: "#AA00AA" } } });
    expect(await (await asPerson("GET", `/id/page/${pageId}/theme`)).json()).toMatchObject({ offer: { kind: "newer", to: { version: before + 1 } }, dismissed: false });
    const up = await asPerson("POST", `/id/page/${pageId}/theme`, { from: id });
    expect(up.status, await up.clone().text()).toBe(200);
    const after = published.at(-1)!;
    expect(after.pageId).toBe(pageId);
    expect(after.html).toContain(`data-version="${before + 1}"`);
    expect(after.html).toContain("--theme-accent:#AA00AA");
    expect(after.html.match(/id="dada-theme"/g)).toHaveLength(1);
    expect(after.html).toContain("<h1>Bonjour</h1>");
    expect((await asPerson("POST", `/id/page/${pageId}/theme/dismiss`)).status).toBe(200);
  });
});
