import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import type { McpServer } from "@modelcontextprotocol/server";
import { describe, expect, it } from "vitest";
import type { ArtifactServerClient } from "../src/artifact-server.js";
import type { LibraryClient, LibraryEntry } from "../src/library.js";
import { treeText } from "../src/library.js";
import { createServer } from "../src/server.js";

async function connect(server: McpServer) {
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client({ name: "test", version: "0" });
  await client.connect(b);
  return client;
}

/** An in-memory stand-in for core's library API. */
function fakeLibrary() {
  const folders: LibraryEntry[] = [];
  const items: LibraryEntry[] = [];
  const versions: { kind: string; ref: string; content: string }[] = [];
  const proposals: Record<string, unknown>[] = [];
  let n = 0;
  const ensure = (path: string): LibraryEntry => {
    let parent: LibraryEntry | undefined;
    for (const name of path.split("/").map((s) => s.trim()).filter(Boolean)) {
      let f = folders.find((x) => x.title === name && (x.parent_id ?? null) === (parent?.id ?? null));
      if (!f) {
        f = { id: `fld_${++n}`, kind: parent ? "folder" : "project", title: name, path: parent ? [...parent.path, parent.title] : [], folder_id: parent?.id ?? null, parent_id: parent?.id ?? null, url: "" };
        folders.push(f);
      }
      parent = f;
    }
    return parent!;
  };
  const find = (pathOrId: string) => folders.find((f) => f.id === pathOrId) ?? (() => {
    const f = folders.find((x) => [...x.path, x.title].join("/") === pathOrId);
    if (!f) throw new Error(`No folder "${pathOrId}". Create it first.`);
    return f;
  })();
  const place = (i: LibraryEntry, folder: string | null | undefined) => {
    if (folder === undefined) return;
    const f = folder ? find(folder) : null;
    i.folder_id = f?.id ?? null;
    i.path = f ? [...f.path, f.title] : [];
  };
  const covers: Record<string, unknown> = {};
  const sets: Record<string, { item_id: string; label: string; kind: string }[]> = {};
  const opened: string[] = [];
  const lib = {
    covers,
    setCover: async (ref: string, cover: Record<string, unknown>) => {
      covers[ref] = cover;
      return { url: (cover.url as string | undefined) ?? `/id/api/library/covers/${ref}/image` };
    },
    resetCover: async (ref: string) => {
      delete covers[ref];
      return { ok: true };
    },
    tree: async () => ({ folders, items }),
    search: async (q: string) => ({ results: [...folders, ...items].filter((e) => e.title.toLowerCase().includes(q.toLowerCase())) }),
    createFolder: async (path: string) => ensure(path),
    core: async (method: string, path: string, body: Record<string, unknown>) => {
      if (method === "POST" && path === "/proposals") {
        proposals.push(body);
        return { proposal: { id: "prp_1", title: body.title, status: "open", link: "/id/proposals/prp_1" }, revised: false };
      }
      throw new Error(`unexpected ${method} ${path}`);
    },
    link: (path: string) => `https://dada.example${path}`,
    recordVersion: async (v: { kind: string; ref: string; content: string }) => {
      versions.push(v);
      return { version: { sha: "abc1234" } };
    },
    fileItem: async (input: { kind: LibraryEntry["kind"]; ref: string; title: string; url?: string; folder?: string | null }) => {
      let i = items.find((x) => x.ref === input.ref && x.kind === input.kind);
      if (!i) items.push((i = { id: `itm_${++n}`, kind: input.kind, ref: input.ref, title: input.title, url: input.url ?? "", path: [], folder_id: null }));
      i.title = input.title;
      place(i, input.folder);
      return i;
    },
    moveItem: async (id: string, folder: string | null) => {
      const i = items.find((x) => x.id === id)!;
      place(i, folder);
      return i;
    },
    saveSet: async (folderId: string, tabs: { item_id: string; label?: string }[]) => {
      const f = folders.find((x) => x.id === folderId)!;
      if (!tabs.length) { delete sets[folderId]; return { set: null }; }
      sets[folderId] = tabs.map((t) => ({ item_id: t.item_id, label: t.label ?? items.find((i) => i.id === t.item_id)!.title, kind: "page" }));
      return { set: { folder: { id: f.id, title: f.title }, tabs: sets[folderId] } };
    },
    getSet: async (folderId: string) => {
      const f = folders.find((x) => x.id === folderId)!;
      return { set: sets[folderId] ? { folder: { id: f.id, title: f.title }, tabs: sets[folderId] } : null };
    },
    addTab: async (folderId: string, itemId: string) => {
      (sets[folderId] ??= []).push({ item_id: itemId, label: items.find((i) => i.id === itemId)!.title, kind: "page" });
      return lib.getSet(folderId);
    },
    removeTab: async (folderId: string, itemId: string) => {
      sets[folderId] = (sets[folderId] ?? []).filter((t) => t.item_id !== itemId);
      if (!sets[folderId].length) delete sets[folderId];
      return lib.getSet(folderId);
    },
    openTab: async (folderId: string, itemId: string) => {
      opened.push(`${folderId}:${itemId}`);
      return { ok: true, screens: opened.length > 1 ? 2 : 0 };
    },
    moveFolder: async (id: string, parent: string | null) => {
      const f = folders.find((x) => x.id === id)!;
      const p = parent ? find(parent) : null;
      f.parent_id = p?.id ?? null;
      f.path = p ? [...p.path, p.title] : [];
      f.kind = p ? "folder" : "project";
      return f;
    },
  };
  return { lib: lib as unknown as LibraryClient, folders, items, versions, proposals };
}

const fakeArtifacts = {
  publishHtml: async (input: { title: string; pageId?: string }) => ({
    pageId: input.pageId ?? "art_1",
    versionId: "v1",
    versionNumber: 1,
    name: input.title,
    access: "workspace",
    links: { review: "https://pages.example.com/r/art_1", artifact: "https://x/a", version: "https://x/v" },
  }),
} as unknown as ArtifactServerClient;

const text = (r: unknown) => ((r as { content: { text: string }[] }).content[0]!.text);

describe("projects and folders tools", () => {
  it("sets and resets a card cover", async () => {
    const { lib } = fakeLibrary();
    const client = await connect(createServer({ client: fakeArtifacts, library: lib }));
    expect(text(await client.callTool({ name: "set_cover", arguments: { page_id: "art_9", image: "https://img.example/hero.jpg" } }))).toMatch(/Cover set/);
    expect((lib as unknown as { covers: Record<string, unknown> }).covers.art_9).toEqual({ url: "https://img.example/hero.jpg" });
    await client.callTool({ name: "set_cover", arguments: { folder_id: "fld_3", image: "data:image/jpeg;base64,AAAA" } });
    expect((lib as unknown as { covers: Record<string, unknown> }).covers.fld_3).toEqual({ image: "data:image/jpeg;base64,AAAA" });
    expect(text(await client.callTool({ name: "set_cover", arguments: { page_id: "art_9", reset: true } }))).toMatch(/by itself again/);
    expect(text(await client.callTool({ name: "set_cover", arguments: { image: "https://x.example/a.jpg" } }))).toMatch(/Give page_id/);
  });

  it("are only offered when the library is configured", async () => {
    const off = await connect(createServer({ client: fakeArtifacts }));
    expect((await off.listTools()).tools.map((t) => t.name)).not.toContain("list_folders");
    const on = await connect(createServer({ client: fakeArtifacts, library: fakeLibrary().lib }));
    const names = (await on.listTools()).tools.map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(["list_folders", "search_library", "create_folder", "move_to_folder"]));
    expect(on.getInstructions()).toContain("list_folders");
  });

  it("creates folders, files a page on publish and moves it", async () => {
    const { lib, items, versions, proposals } = fakeLibrary();
    const client = await connect(createServer({ client: fakeArtifacts, library: lib }));
    expect(text(await client.callTool({ name: "create_folder", arguments: { path: "Nuit Blanche/Repérages" } }))).toMatch(/Nuit Blanche \/ Repérages/);
    const pub = await client.callTool({ name: "publish_page", arguments: { title: "Moodboard", html: "<p>x</p>", folder: "Nuit Blanche/Repérages" } });
    expect(text(pub)).toContain("Filed in Nuit Blanche / Repérages.");
    expect(items[0]).toMatchObject({ kind: "page", ref: "art_1", url: "https://pages.example.com/r/art_1" });
    // Each publish is also saved as a version in the team's git history.
    expect(versions[0]).toMatchObject({ kind: "page", ref: "art_1", content: "<p>x</p>" });


    // The same name in the same folder: the agent is sent back to the page that exists.
    const twin = await client.callTool({ name: "publish_page", arguments: { title: "moodboard ", html: "<p>z</p>", folder: "Nuit Blanche/Repérages" } });
    expect(twin.isError).toBe(true);
    expect(text(twin)).toContain("already exists in Nuit Blanche / Repérages (page_id art_1)");
    expect(items).toHaveLength(1);

    // A new version of a published page is a proposal, not a publish.
    const changed = await client.callTool({ name: "publish_page", arguments: { title: "Moodboard", html: "<p>y</p>", page_id: "art_1", summary: "Plus de photos" } });
    expect(text(changed)).toContain("not published yet");
    expect(text(changed)).toContain("see your draft live");
    expect(text(changed)).toContain("answer_proposal");
    // Nothing to look at: no link to a page in what the agent is told.
    expect(text(changed)).not.toContain("https://dada.example/id/proposals/prp_1");
    expect(proposals[0]).toMatchObject({ kind: "page", ref: "art_1", content: "<p>y</p>", summary: "Plus de photos" });

    await client.callTool({ name: "create_folder", arguments: { path: "Nuit Blanche/Écriture" } });
    const moved = await client.callTool({ name: "move_to_folder", arguments: { page_id: "art_1", to: "Nuit Blanche/Écriture" } });
    expect(text(moved)).toBe('Moved "Moodboard" to Nuit Blanche / Écriture.');
    const listing = text(await client.callTool({ name: "list_folders", arguments: {} }));
    expect(listing).toContain('- Project "Nuit Blanche"');
    expect(listing).toContain('  - Folder "Écriture"');
    expect(listing).toContain('    · page "Moodboard"');

    const missing = await client.callTool({ name: "publish_page", arguments: { title: "Other", html: "<p>x</p>", folder: "Nope" } });
    expect(missing.isError).toBeFalsy();
    expect(text(missing)).toContain("published but not filed");
  });

  it("makes a second page of the same name only when asked for a copy", async () => {
    const { lib, items } = fakeLibrary();
    const client = await connect(createServer({ client: fakeArtifacts, library: lib }));
    await client.callTool({ name: "create_folder", arguments: { path: "Film Nord" } });
    await client.callTool({ name: "publish_page", arguments: { title: "Plan", html: "<p>x</p>", folder: "Film Nord" } });
    expect((await client.callTool({ name: "publish_page", arguments: { title: "Plan", html: "<p>y</p>", folder: "Film Nord" } })).isError).toBe(true);
    // Another folder is another place: no clash.
    expect((await client.callTool({ name: "publish_page", arguments: { title: "Plan", html: "<p>y</p>" } })).isError).toBeFalsy();
    const copy = await client.callTool({ name: "publish_page", arguments: { title: "Plan", html: "<p>z</p>", folder: "Film Nord", new_page: true } });
    expect(copy.isError).toBeFalsy();
  });

  it("ties pages into a set with a tab bar", async () => {
    const { lib } = fakeLibrary();
    const client = await connect(createServer({ client: fakeArtifacts, library: lib }));
    await client.callTool({ name: "create_folder", arguments: { path: "Film Nord/Découpage" } });
    await client.callTool({ name: "publish_page", arguments: { title: "Lecteur du film", html: "<p>x</p>", folder: "Film Nord/Découpage" } });
    const r = await client.callTool({ name: "make_set", arguments: { folder: "Film Nord/Découpage", tabs: [{ item_id: "itm_3", label: "Lecteur" }] } });
    expect(text(r)).toBe('"Découpage" is now a set of 1 pages: Lecteur. Each of them shows this tab bar.');
    expect(text(await client.callTool({ name: "make_set", arguments: { folder: "Film Nord/Découpage", tabs: [] } }))).toContain("no longer a set");
    expect((await client.callTool({ name: "make_set", arguments: { folder: "Nope", tabs: [] } })).isError).toBe(true);
  });

  it("adds, opens and detaches one tab", async () => {
    const { lib } = fakeLibrary();
    const client = await connect(createServer({ client: fakeArtifacts, library: lib }));
    await client.callTool({ name: "create_folder", arguments: { path: "Film Nord/Découpage" } });
    await client.callTool({ name: "publish_page", arguments: { title: "Lecteur du film", html: "<p>x</p>", folder: "Film Nord/Découpage" } });
    const budget = await lib.fileItem({ kind: "page", ref: "pg_budget", title: "Budget", folder: "Film Nord/Découpage" });
    await client.callTool({ name: "make_set", arguments: { folder: "Film Nord/Découpage", tabs: [{ item_id: "itm_3", label: "Lecteur" }] } });
    const added = await client.callTool({ name: "add_tab", arguments: { folder: "Film Nord/Découpage", item_id: budget.id } });
    expect(text(added)).toBe('"Découpage" now has 2 tabs: Lecteur · Budget.');
    expect(text(await client.callTool({ name: "open_tab", arguments: { folder: "Film Nord/Découpage", tab: "budget" } }))).toContain("no page of this set open");
    expect(text(await client.callTool({ name: "open_tab", arguments: { folder: "Film Nord/Découpage", tab: "itm_3" } }))).toBe('Opening "Lecteur" in "Découpage". Shown on 2 open screens.');
    expect((await client.callTool({ name: "open_tab", arguments: { folder: "Film Nord/Découpage", tab: "Montage" } })).isError).toBe(true);
    expect(text(await client.callTool({ name: "remove_tab", arguments: { folder: "Film Nord/Découpage", tab: "Budget" } }))).toBe('"Budget" is no longer a tab. Tabs left: Lecteur.');
  });

  it("files a new deck too", async () => {
    const { lib, items } = fakeLibrary();
    await lib.createFolder("Saison 2");
    const client = await connect(createServer({ client: fakeArtifacts, library: lib }));
    const r = await client.callTool({
      name: "create_deck",
      arguments: { deck: { title: "Pitch", slides: [{ layout: "title", title: "Pitch" }] }, folder: "Saison 2" },
    });
    expect(text(r)).toContain("Filed in Saison 2.");
    expect(items[0]).toMatchObject({ kind: "deck" });
  });

  it("writes the tree as readable text", () => {
    expect(treeText({ folders: [], items: [] })).toBe("No projects yet.");
  });
});
