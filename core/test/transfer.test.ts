import { strFromU8, strToU8 } from "fflate";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Canvases } from "../src/canvas.ts";
import { Store } from "../src/db.ts";
import { Library, type Viewer } from "../src/library.ts";
import { Media } from "../src/media.ts";
import { Mediatheque } from "../src/mediatheque.ts";
import { Sheets } from "../src/sheet.ts";
import { SKILL_FILE, SKILL_KIND } from "../src/skills.ts";
import { Themes } from "../src/themes.ts";
import { packBundle, rehost, replaceAll, stableUrl, Transfers, unpackBundle, type TransferSink, type TransferSource } from "../src/transfer.ts";
import { VersionStore } from "../src/versions.ts";
import { Work } from "../src/work.ts";
import type { Actor } from "../src/work-routes.ts";

/** One organisation: its own database, files and pages (pages and decks kept in a map, as artifact-server would). */
function org(name: string, url: string) {
  const store = new Store(":memory:");
  const ws = store.createWorkspace(name, "selfhost");
  const camille = store.createUser("camille@example.com", "Camille", "camille-password");
  store.addMember(ws.id, camille.id, "owner");
  const library = new Library(store.db);
  const dir = mkdtempSync(join(tmpdir(), "dada-transfer-"));
  const versions = new VersionStore(dir);
  const pages = new Map<string, { html?: string; deck?: unknown; title: string }>();
  const docs = new Map<string, { title: string; state?: Uint8Array; markdown?: string; replace: Record<string, string>; rehost?: { from: string; to: string; ids: string[] } }>();
  let n = 0;
  const source: TransferSource = {
    page: async (_a, ref) => (pages.get(ref)?.html ? { html: pages.get(ref)!.html! } : null),
    deck: async (_a, ref) => (pages.get(ref)?.deck ? { deck: pages.get(ref)!.deck } : null),
    writeState: async (_a, ref) => (docs.get(ref)?.state ? { title: docs.get(ref)!.title, state: Buffer.from(docs.get(ref)!.state!).toString("base64") } : null),
    writeMarkdown: async (_a, ref) => (docs.has(ref) ? { title: docs.get(ref)!.title, markdown: docs.get(ref)!.markdown ?? "" } : null),
  };
  const sink: TransferSink = {
    page: async (_a, p) => {
      const ref = p.pageId ?? `art_${name}${++n}`;
      pages.set(ref, { html: p.html, title: p.title });
      return { ref, url: `https://${name}.pages.example.com/p/${ref}`, title: p.title };
    },
    deck: async (_a, d) => {
      const ref = d.pageId ?? `art_${name}${++n}`;
      pages.set(ref, { deck: d.deck, title: String((d.deck as { title?: string }).title) });
      return { ref, url: `https://${name}.pages.example.com/p/${ref}`, title: "deck" };
    },
    write: async (_a, w) => {
      docs.set(w.id, { title: w.title, state: w.state, markdown: w.markdown, replace: w.replace, rehost: w.rehost });
      return { ref: w.id, url: `${url}/id/write/d/${w.id}`, title: w.title };
    },
  };
  const sheets = new Sheets(store.db);
  const media = new Media(store.db, mkdtempSync(join(tmpdir(), "dada-transfer-media-")), url);
  const mediatheque = new Mediatheque(store.db, media, library, sheets, { autoProcess: false });
  const transfers = new Transfers({
    library,
    store,
    sheets,
    canvases: new Canvases(store.db),
    versions,
    work: new Work(store.db),
    themes: new Themes(store.db, `${url}/id/theme-files`),
    media,
    mediatheque,
    publicUrl: url,
    source,
    sink,
  });
  const a: Actor = { user: camille, workspaceId: ws.id, role: "owner", agent: null };
  const viewer: Viewer = { userId: camille.id, workspaceId: ws.id, role: "owner" };
  return { store, ws, library, versions, pages, docs, transfers, a, viewer, mediatheque, media, sheets, deps: transfers as unknown as { d: Record<string, unknown> } };
}

describe("addresses after a transfer", () => {
  it("moves the first organisation's address only for what travelled", () => {
    const ids = new Set(["0ebcce1b-d302", "fld_new-0001"]);
    const from = "https://nord.example.com";
    const to = "https://sud.example.com";
    expect(rehost(`<a href="${from}/review?doc=write%3A0ebcce1b-d302&amp;folder=fld_new-0001">x</a>`, from, to, ids)).toBe(`<a href="${to}/review?doc=write%3A0ebcce1b-d302&amp;folder=fld_new-0001">x</a>`);
    expect(rehost(`${from}/id/library/go/fld_stayed-01 and ${from}`, from, to, ids)).toBe(`${from}/id/library/go/fld_stayed-01 and ${from}`);
    expect(rehost(`"${from}/id/write/d/0ebcce1b-d302\\"`, from, to, ids)).toBe(`"${to}/id/write/d/0ebcce1b-d302\\"`);
  });

  it("drops the version a page address was made at", () => {
    expect(stableUrl("https://a.example.com/review?project=p1&artifact=art_1&version=v9")).toBe("https://a.example.com/review?project=p1&artifact=art_1");
    expect(stableUrl("/id/sheet/sh_1")).toBe("/id/sheet/sh_1");
  });
});

describe("sending a project to another organisation", () => {
  it("makes the whole project again, with its links, media, sheet, canvas, skill and tasks", async () => {
    const nord = org("nord", "https://nord.example.com");
    const sud = org("sud", "https://sud.example.com");
    const d = nord.deps.d as { sheets: Sheets; canvases: Canvases; work: Work; media: Media };

    // A project in Nord: a deck, a page that links to it and shows a photo, a doc, a sheet, a canvas.
    const project = nord.library.ensurePath(nord.viewer, "Nuit Blanche");
    const scouting = nord.library.ensurePath(nord.viewer, "Nuit Blanche/Repérages");
    const photo = await d.media.put(nord.viewer, { name: "quai.png", mime: "image/png", bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]) });
    nord.pages.set("art_deck1", { title: "Pitch", deck: { title: "Pitch", slides: [{ id: "intro", layout: "title", title: "Nuit Blanche" }] } });
    const deckItem = nord.library.upsertItem(nord.viewer, { kind: "deck", ref: "art_deck1", title: "Pitch", url: "https://nord.pages.example.com/p/art_deck1", folderId: project.id });
    nord.pages.set("art_page1", { title: "Quai", html: `<a href="https://nord.example.com/id/library/go/${deckItem.id}">Pitch</a><img src="${photo.url}">` });
    const pageItem = nord.library.upsertItem(nord.viewer, { kind: "page", ref: "art_page1", title: "Quai", url: "https://nord.pages.example.com/p/art_page1", folderId: scouting.id });
    nord.docs.set("doc-aaaaaa1", { title: "Note", markdown: "# Note\n\nTexte", replace: {} });
    nord.library.upsertItem(nord.viewer, { kind: "write", ref: "doc-aaaaaa1", title: "Note", url: "https://nord.example.com/id/write/d/doc-aaaaaa1", folderId: project.id });
    const actor = { userId: nord.a.user.id, userName: "Camille", workspaceId: nord.ws.id, agent: null };
    const sheet = d.sheets.create(actor, { title: "Planning" });
    const status = sheet.items.find((x) => x.id === "status")!;
    const firstTag = d.sheets.lists(nord.ws.id, []).tags.find((t) => t.list_id === status.list)!;
    d.sheets.apply(actor, sheet.sheet.id, [{ op: "cell", row: "r1", col: "name", value: "Quai" }, { op: "cell", row: "r1", col: "status", value: [firstTag.id] }, { op: "cell", row: "r1", col: "who", value: [`u:${nord.a.user.id}`] }]);
    nord.library.upsertItem(nord.viewer, { kind: "sheet", ref: sheet.sheet.id, title: "Planning", url: `/id/sheet/${sheet.sheet.id}`, folderId: project.id });
    const board = d.canvases.create(actor, { title: "Moodboard" });
    d.canvases.apply(actor, board.canvas.id, [{ op: "put", node: { id: "n1", type: "frame", page: "p1", ref: "art_page1", order: 2 } as never }]);
    nord.library.upsertItem(nord.viewer, { kind: "board", ref: board.canvas.id, title: "Moodboard", url: `/id/canvas/${board.canvas.id}`, folderId: project.id });
    await nord.versions.record({ workspaceId: nord.ws.id, kind: SKILL_KIND, ref: project.id, file: SKILL_FILE, title: "Skill", content: "Ton : sobre.\n", person: nord.a.user, agent: null });
    const t1 = d.work.createTask({ workspaceId: nord.ws.id, projectId: project.id, title: "Repérer le quai", by: { id: nord.a.user.id, name: "Camille" } }).task;
    d.work.createTask({ workspaceId: nord.ws.id, projectId: project.id, title: "Monter le pitch", dependsOn: [t1.id], by: { id: nord.a.user.id, name: "Camille" } });

    const bundle = await nord.transfers.build(nord.a, project.id, { org: "Nord" });
    expect(bundle.manifest.items).toHaveLength(5);
    expect(bundle.manifest.media).toHaveLength(1);
    // Through the .dada file, as it travels.
    const back = unpackBundle(packBundle(bundle));
    const result = await sud.transfers.import(sud.a, back);

    expect(result.name).toBe("Nuit Blanche");
    expect(result.counts).toMatchObject({ folders: 2, page: 1, deck: 1, write: 1, sheet: 1, board: 1, media: 1, tasks: 2 });
    const tree = sud.library.tree(sud.viewer);
    expect(tree.folders.map((f) => f.name).sort()).toEqual(["Nuit Blanche", "Repérages"]);
    const newDeck = tree.items.find((i) => i.kind === "deck")!;
    const newPage = tree.items.find((i) => i.kind === "page")!;
    // The page points at Sud's deck and Sud's copy of the photo.
    const html = sud.pages.get(newPage.ref)!.html!;
    expect(html).toContain(`https://sud.example.com/id/library/go/${newDeck.id}`);
    expect(html).not.toContain("nord.example.com");
    expect(html).toMatch(/https:\/\/sud\.example\.com\/id\/media\/med_[a-f0-9]{32}\/quai\.png/);
    // The canvas frame shows Sud's page; the sheet keeps its status and finds Camille by e-mail.
    const sd = sud.deps.d as { sheets: Sheets; canvases: Canvases; work: Work; versions: VersionStore };
    const newBoard = tree.items.find((i) => i.kind === "board")!;
    expect(sd.canvases.read({ workspaceId: sud.ws.id }, newBoard.ref).nodes.find((x) => x.id === "n1")).toMatchObject({ ref: newPage.ref });
    const newSheet = tree.items.find((i) => i.kind === "sheet")!;
    const row = sd.sheets.read({ workspaceId: sud.ws.id }, newSheet.ref).items.find((x) => x.id === "r1")!;
    const sudStatus = sd.sheets.lists(sud.ws.id, []).tags.find((t) => t.id === (row.cells as Record<string, string[]>).status![0]);
    expect(sudStatus?.name).toBe(firstTag.name);
    expect((row.cells as Record<string, string[]>).who).toEqual([`u:${sud.a.user.id}`]);
    // The doc was made from its text, under the id chosen here.
    const newDoc = tree.items.find((i) => i.kind === "write")!;
    expect(sud.docs.get(newDoc.ref)?.markdown).toContain("Texte");
    // Skill and tasks, with their order.
    expect(await sud.versions.readAt(sud.ws.id, SKILL_KIND, result.folder_id, SKILL_FILE, "main")).toBe("Ton : sobre.\n");
    const tasks = sd.work.tasks(result.folder_id);
    expect(tasks.map((t) => t.title).sort()).toEqual(["Monter le pitch", "Repérer le quai"]);
    expect(sd.work.deps(tasks.find((t) => t.title === "Monter le pitch")!)).toEqual([tasks.find((t) => t.title === "Repérer le quai")!.id]);
    expect(pageItem.id).not.toBe(newPage.id);

    // Twice: a second project, never merged into the first.
    const again = await sud.transfers.import(sud.a, back);
    expect(again.name).toBe("Nuit Blanche (2)");
  });

  it("makes a workflow again, up to date although its files moved, and a canvas of any size", async () => {
    const nord = org("nord", "https://nord.example.com");
    const sud = org("sud", "https://sud.example.com");
    const from = (nord.deps.d as { canvases: Canvases }).canvases;
    const actor = { userId: nord.a.user.id, userName: "Camille", workspaceId: nord.ws.id, agent: null };
    const project = nord.library.ensurePath(nord.viewer, "Film");
    const image = async (n: number) => {
      const { url } = await nord.media.put(nord.viewer, { name: `${n}.png`, mime: "image/png", bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 4, 5, n]) });
      return new URL(url, "https://nord.example.com").href;
    };
    const put = (node: Record<string, unknown>) => ({ op: "put" as const, node: { page: "p1", x: 0, y: 0, ...node } as never });
    const file = (canvas: { id: string; title: string }) => nord.library.upsertItem(nord.viewer, { kind: "board", ref: canvas.id, title: canvas.title, url: `/id/canvas/${canvas.id}`, folderId: project.id });

    const { canvas: workflow } = from.create(actor, { title: "Étapes", workflow: true });
    from.apply(actor, workflow.id, [
      put({ id: "photo", type: "step", output: "image", ai: false, src: await image(1) }),
      put({ id: "poster", type: "step", output: "image", ai: true, text: "Une affiche", model: "image-1", result: { src: await image(2) } }),
      put({ id: "big", type: "step", output: "image", ai: true, model: "image-2", result: { src: "https://files.example.com/affiche.png" } }),
      put({ id: "film", type: "step", output: "video", ai: true, text: "Un film", model: "video-1" }),
      put({ id: "a3", type: "arrow", from: "poster", to: "big" }),
      put({ id: "a1", type: "arrow", from: "photo", to: "poster" }),
      put({ id: "a2", type: "arrow", from: "poster", to: "film" }),
    ]);
    file(workflow);
    const { canvas: wall } = from.create(actor, { title: "Mur" });
    for (const half of [0, 1]) from.apply(actor, wall.id, Array.from({ length: 300 }, (_, i) => put({ id: `n${half * 300 + i}`, type: "sticky", text: "Idée" })));
    file(wall);

    // An older version packed what it had added, tied to the steps.
    const bundle = unpackBundle(packBundle(await nord.transfers.build(nord.a, project.id, { org: "Nord" })));
    const name = Object.keys(bundle.files).find((f) => strFromU8(bundle.files[f]!).includes('"type":"step"'))!;
    const data = JSON.parse(strFromU8(bundle.files[name]!));
    data.nodes.push(
      { id: "p2", type: "page", page: null, name: "Deux" },
      { id: "note", type: "sticky", page: "p1", x: 0, y: 0, text: "Note" },
      { id: "n1", type: "arrow", page: "p1", from: "photo", to: "note" },
      { id: "n2", type: "arrow", page: "p1", from: "note", to: "poster" },
    );
    bundle.files[name] = strToU8(JSON.stringify(data));
    const result = await sud.transfers.import(sud.a, bundle);
    expect(result.notes).toEqual([]);
    const to = (sud.deps.d as { canvases: Canvases }).canvases;
    const arrived = (title: string) => to.read({ workspaceId: sud.ws.id }, sud.library.tree(sud.viewer).items.find((i) => i.title === title)!.ref);
    const steps = arrived("Étapes");
    expect(steps.canvas.id).toMatch(/^wfl_/);
    expect(steps.nodes.find((n) => n.id === "photo")!.src).toMatch(/^https:\/\/sud\.example\.com\/id\/media\//);
    expect((steps.nodes.find((n) => n.id === "poster") as { result?: { src: string } }).result!.src).toMatch(/^https:\/\/sud\.example\.com\/id\/media\//);
    expect(steps.nodes.map((n) => n.id).sort()).toEqual(["a1", "a2", "a3", "big", "film", "p1", "photo", "poster"]);
    expect(steps.steps!.redo).toEqual(["film"]);
    expect(arrived("Mur").nodes).toHaveLength(601);
  });

  it("brings the media library, fixes links to what travelled, and keeps a private project private", async () => {
    const nord = org("nord", "https://nord.example.com");
    const sud = org("sud", "https://sud.example.com");
    const nd = nord.deps.d as { work: Work };
    // Nora is in both teams; Sam only in Sud.
    const noraN = nord.store.createUser("nora@example.com", "Nora", "nora-password-1");
    nord.store.addMember(nord.ws.id, noraN.id, "member");
    const noraS = sud.store.createUser("nora@example.com", "Nora", "nora-password-1");
    sud.store.addMember(sud.ws.id, noraS.id, "member");
    const sam = sud.store.createUser("sam@example.com", "Sam", "sam-password-12");
    sud.store.addMember(sud.ws.id, sam.id, "member");

    const project = nord.library.ensurePath(nord.viewer, "Layer");
    const shots = nord.library.ensurePath(nord.viewer, "Layer/Plans");
    nord.library.access.setOpen(project.id, false);
    nord.library.access.setMember(project.id, noraN.id, nord.library.access.rolesFor(nord.ws.id, project.id).teamRole, nord.a.user.id);

    // A photo sent to the media library, filed in a sub-folder, never shown in a page.
    const actor = { userId: nord.a.user.id, userName: "Camille", workspaceId: nord.ws.id, agent: null };
    const file = await nord.media.put(nord.viewer, { name: "plan-01.jpg", mime: "image/jpeg", bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]) });
    const photo = nord.mediatheque.add(nord.viewer, actor, { file_id: file.id, folder_id: shots.id, tags: ["Quai"] });

    // A doc, and a page linking to it and to the photo with full addresses of Nord.
    nord.docs.set("doc-bbbbbb1", { title: "Plan", markdown: "# Plan", replace: {} });
    nord.library.upsertItem(nord.viewer, { kind: "write", ref: "doc-bbbbbb1", title: "Plan", url: "https://nord.example.com/id/write/d/doc-bbbbbb1", folderId: project.id });
    const html = `<a href="https://nord.example.com/review?doc=write%3Adoc-bbbbbb1&amp;folder=${shots.id}">Plan</a> <a href="https://nord.example.com/id/mediatheque/m/${photo.id}?folder=${shots.id}">photo</a> <a href="https://nord.example.com/id/library/go/fld_elsewhere-0001">ailleurs</a>`;
    nord.pages.set("art_p1", { title: "Index", html });
    nord.library.upsertItem(nord.viewer, { kind: "page", ref: "art_p1", title: "Index", url: "https://nord.pages.example.com/p/art_p1", folderId: project.id });
    const task = nd.work.createTask({ workspaceId: nord.ws.id, projectId: project.id, title: "Relire le plan", by: { id: nord.a.user.id, name: "Camille" } }).task;
    nd.work.setStatus(task.id, "review", { id: nord.a.user.id, name: "Camille" });

    // Said before sending.
    const plan = nord.transfers.plan(nord.a, project.id);
    expect(plan.private).toBe(true);
    expect(plan.library).toMatchObject({ files: 1, heavy: 0, on_drive: 0 });
    expect(plan.travels.join(" ")).toContain("1 média de la médiathèque");
    expect(plan.stays.join(" ")).toContain("anciennes versions");

    const result = await sud.transfers.import(sud.a, unpackBundle(packBundle(await nord.transfers.build(nord.a, project.id, { org: "Nord" }))));
    expect(result.counts.library).toBe(1);

    // The photo is in Sud's media library, in the new "Plans", with its tag.
    const newShots = sud.library.tree(sud.viewer).folders.find((f) => f.name === "Plans")!;
    const list = sud.mediatheque.list(sud.viewer, { folder: newShots.id });
    expect(list.items).toHaveLength(1);
    expect(list.items[0]!.tags.map((t) => t.name)).toEqual(["Quai"]);
    const newPhoto = list.items[0]!;

    // Links to what travelled now open in Sud; the one to something that stayed still opens in Nord.
    const newPage = sud.library.tree(sud.viewer).items.find((i) => i.kind === "page")!;
    const newDoc = sud.library.tree(sud.viewer).items.find((i) => i.kind === "write")!;
    const out = sud.pages.get(newPage.ref)!.html!;
    expect(out).toContain(`https://sud.example.com/review?doc=write%3A${newDoc.ref}&amp;folder=${newShots.id}`);
    expect(out).toContain(`https://sud.example.com/id/mediatheque/m/${newPhoto.id}?folder=${newShots.id}`);
    expect(out).toContain("https://nord.example.com/id/library/go/fld_elsewhere-0001");
    // Docs get the same rule (Write applies it).
    expect(sud.docs.get(newDoc.ref)!.rehost).toMatchObject({ from: "https://nord.example.com", to: "https://sud.example.com" });
    expect(sud.docs.get(newDoc.ref)!.rehost!.ids).toEqual(expect.arrayContaining([newDoc.ref, newShots.id, newPhoto.id]));

    // Still private: Nora (named, and a member here) gets in, Sam does not.
    const newRoot = sud.library.folder(result.folder_id)!;
    expect(sud.library.access.isOpen(newRoot)).toBe(false);
    expect(sud.library.canSeeFolder({ userId: noraS.id, workspaceId: sud.ws.id, role: "member" }, newRoot.id)).toBe(true);
    expect(sud.library.canSeeFolder({ userId: sam.id, workspaceId: sud.ws.id, role: "member" }, newRoot.id)).toBe(false);
    expect(result.notes.join(" ")).toContain("privé");

    // The task waiting for review still waits for review.
    expect((sud.deps.d as { work: Work }).work.tasks(result.folder_id)[0]!.status).toBe("review");
  });

  it("archives a moved project, and shelves a moved folder", async () => {
    const nord = org("nord", "https://nord.example.com");
    const project = nord.library.ensurePath(nord.viewer, "Atlas");
    const sub = nord.library.ensurePath(nord.viewer, "Atlas/Croquis");
    nord.transfers.retireOriginal(nord.a, sub.id, "Déplacé vers Sud.");
    const shelf = nord.library.folder(nord.library.folder(sub.id)!.parent_id!)!;
    expect(shelf.name).toBe("Envoyés ailleurs");
    expect(shelf.archived_at).toBeTruthy();
    nord.transfers.retireOriginal(nord.a, project.id, "Déplacé vers Sud.");
    expect(nord.library.folder(project.id)!.archived_at).toBeTruthy();
    expect(nord.library.folder(project.id)!.description).toContain("Déplacé vers Sud.");
  });

  it("refuses to send for a plain member, and refuses a file that is not a project", async () => {
    const nord = org("nord", "https://nord.example.com");
    const lea = nord.store.createUser("lea@example.com", "Léa", "lea-password-1");
    nord.store.addMember(nord.ws.id, lea.id, "member");
    const project = nord.library.ensurePath(nord.viewer, "Atlas");
    nord.library.access.setMember(project.id, lea.id, "viewer" as never, nord.a.user.id);
    await expect(nord.transfers.build({ user: lea, workspaceId: nord.ws.id, role: "member", agent: null }, project.id, { org: "Nord" })).rejects.toThrow();
    expect(() => unpackBundle(new Uint8Array([1, 2, 3]))).toThrow(/pas un projet/);
  });

  it("replaces the longest match first", () => {
    expect(replaceAll("https://a.test/id/library/go/itm_1 itm_1", new Map([["itm_1", "itm_9"], ["https://a.test/id/library/go/itm_1", "https://b.test/id/library/go/itm_9"]]))).toBe("https://b.test/id/library/go/itm_9 itm_9");
  });
});
