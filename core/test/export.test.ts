import ExcelJS from "exceljs";
import { strFromU8, unzipSync } from "fflate";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ArtifactServerBridge } from "../src/artifact-server.ts";
import { createApp } from "../src/app.ts";
import { Canvases } from "../src/canvas.ts";
import { loadConfig } from "../src/config.ts";
import { Store } from "../src/db.ts";
import { canvasPageToSvg, canvasToMarkdown, wrap } from "../src/export-canvas.ts";
import { deckToMarkdown, deckToPptx, htmlText, imageSize } from "../src/export-deck.ts";
import { markdownToDocx, markdownToHtml } from "../src/export-doc.ts";
import { flattenSheet, sheetToCsv, sheetToMarkdown, sheetToXlsx } from "../src/export-sheet.ts";
import { safeName } from "../src/export.ts";
import { Library } from "../src/library.ts";
import { LogMailer } from "../src/mail.ts";
import { Sheets } from "../src/sheet.ts";
import { VersionStore } from "../src/versions.ts";
import { SAMPLE_DECK, SAMPLE_DOC } from "./export-samples.ts";
import { Browser, fakeBridge, signInWithCode } from "./helpers.ts";

const PORT = 4996;

describe("export formats", () => {
  it("writes a Word file with headings, lists, a table and a link, and never runs HTML", async () => {
    const buf = await markdownToDocx("Note d'intention", SAMPLE_DOC);
    const files = unzipSync(new Uint8Array(buf));
    const xml = strFromU8(files["word/document.xml"]!);
    expect(xml).toContain("Heading1");
    expect(xml).toContain("Quai de Seine");
    expect(xml).toContain("<w:tbl>");
    expect(xml).toContain("w:numPr");
    expect(xml).toContain("☑");
    expect(strFromU8(files["word/_rels/document.xml.rels"]!)).toContain("https://example.com/dossier");
    const html = markdownToHtml(SAMPLE_DOC);
    expect(html).toContain("<table>");
    expect(html).not.toContain("<script>");
  });

  it("writes an Excel file with real numbers, dates, chips as names and a status colour", async () => {
    const items = [
      { id: "name", type: "column", name: "Nom", kind: "text", order: 1 },
      { id: "st", type: "column", name: "Statut", kind: "status", order: 2 },
      { id: "who", type: "column", name: "Qui", kind: "people", order: 3 },
      { id: "d", type: "column", name: "Début", kind: "date", order: 4 },
      { id: "n", type: "column", name: "Budget", kind: "number", order: 5 },
      { id: "ok", type: "column", name: "Validé", kind: "check", order: 6 },
      { id: "r2", type: "row", order: 2, cells: { name: "Gare", n: 800 } },
      { id: "r1", type: "row", order: 1, cells: { name: "Quai; nuit", st: ["tag_aaaaaaaa"], who: ["u:1", "a:2"], d: "2026-12-20", n: 1200.5, ok: true } },
    ];
    const flat = flattenSheet("Planning", items, {
      tags: new Map([["tag_aaaaaaaa", { name: "En cours", color: "blue" }]]),
      people: new Map([
        ["u:1", "Léa"],
        ["a:2", "Claude"],
      ]),
      links: new Map(),
    });
    expect(flat.rows[0]![0]!.text).toBe("Quai; nuit");
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load((await sheetToXlsx(flat)) as never);
    const ws = wb.worksheets[0]!;
    expect(ws.name).toBe("Planning");
    expect(ws.getRow(1).getCell(1).value).toBe("Nom");
    expect(ws.getRow(2).getCell(2).value).toBe("En cours");
    expect(ws.getRow(2).getCell(3).value).toBe("Léa, Claude");
    expect(ws.getRow(2).getCell(4).value).toBeInstanceOf(Date);
    expect(ws.getRow(2).getCell(5).value).toBe(1200.5);
    expect(ws.getRow(2).getCell(6).value).toBe(true);
    expect(ws.getRow(3).getCell(1).value).toBe("Gare");
    expect(sheetToCsv(flat)).toContain('"Quai; nuit";En cours;Léa, Claude;20/12/2026;1200,5;Oui');
    expect(sheetToMarkdown(flat)).toContain("| Nom | Statut |");
  });

  it("writes a PowerPoint file: one slide each, real text, notes kept", async () => {
    const buf = await deckToPptx(SAMPLE_DECK, { loadImage: async () => null });
    const files = unzipSync(new Uint8Array(buf));
    const slides = Object.keys(files).filter((f) => /^ppt\/slides\/slide\d+\.xml$/.test(f));
    expect(slides).toHaveLength(6);
    expect(strFromU8(files["ppt/slides/slide1.xml"]!)).toContain("Nuit Blanche");
    expect(strFromU8(files["ppt/slides/slide2.xml"]!)).toContain("quais");
    expect(strFromU8(files["ppt/slides/slide6.xml"]!)).toContain("20, 21 et 22 décembre");
    expect(Object.keys(files).some((f) => f.startsWith("ppt/notesSlides/") && strFromU8(files[f]!).includes("Commencer par le lieu"))).toBe(true);
    expect(deckToMarkdown(SAMPLE_DECK)).toContain("## 2. Le plan");
    expect(htmlText("<p>a&amp;b</p><script>x</script><p>c</p>")).toBe("a&b\nc");
  });

  it("reads picture sizes and draws a canvas page", () => {
    const png = Buffer.from("89504e470d0a1a0a0000000d4948445200000280000001e008060000", "hex");
    expect(imageSize(png)).toEqual({ w: 640, h: 480 });
    expect(wrap("un deux trois quatre", 80, 20)).toEqual(["un deux", "trois", "quatre"]);
    const nodes = [
      { id: "p1", type: "page", page: null, name: "Page 1" },
      { id: "s", type: "section", page: "p1", x: 0, y: 0, w: 600, h: 400, text: "Idées" },
      { id: "a", type: "sticky", page: "p1", x: 20, y: 20, w: 200, h: 160, text: "Tourner <la nuit>", color: "pink" },
      { id: "b", type: "shape", page: "p1", x: 300, y: 20, w: 200, h: 120, text: "Montage" },
      { id: "l", type: "arrow", page: "p1", from: "a", to: "b", label: "puis" },
    ];
    const svg = canvasPageToSvg(nodes, "p1");
    expect(svg).toContain("Tourner &lt;la");
    expect(svg).toContain("<path");
    expect(canvasToMarkdown("Moodboard", nodes)).toContain("## Idées\n\n- Tourner <la nuit>\n- [Montage]");
    expect(safeName('a/b:c*?"<>|. ')).toBe("a b c");
  });
});

describe("export over HTTP: one item, or a whole project as a .zip", () => {
  const config = loadConfig({
    DADA_PUBLIC_URL: `http://localhost:${PORT}`,
    DADA_DATA_DIR: ":memory:",
    DADA_INTERNAL_SECRET: "s3cret",
    // No connector in tests: decks, pages and docs come from the saved versions.
    DADA_CONNECTOR_INTERNAL_URL: "http://127.0.0.1:9",
  });
  const store = new Store(":memory:");
  const versions = new VersionStore(":memory:");
  const mailer = new LogMailer();
  const base = `http://localhost:${PORT}`;
  const owner = new Browser(() => base);
  const partner = new Browser(() => base);
  let close: () => void;
  const ids: Record<string, string> = {};

  beforeAll(async () => {
    const { app } = await createApp(config, store, { mailer, bridge: fakeBridge() as unknown as ArtifactServerBridge, social: [], versions });
    const server = app.listen(PORT);
    await new Promise((r) => server.once("listening", r));
    close = () => server.close();
    const ws = store.createWorkspace("Studio", "selfhost");
    const a = store.createUser("camille@studio.test", "Camille");
    const b = store.createUser("nora@studio.test", "Nora");
    store.addMember(ws.id, a.id, "owner");
    store.addMember(ws.id, b.id, "member");
    const lib = new Library(store.db);
    const viewer = { userId: a.id, workspaceId: ws.id, role: "owner" as const };
    const project = lib.createFolder(viewer, { name: "Nuit Blanche" });
    const sub = lib.createFolder(viewer, { name: "Repérages", parentId: project.id });
    const secret = lib.createFolder(viewer, { name: "Budget" });
    lib.setAccess(viewer, secret.id, { restricted: true, userIds: [] });
    ids.project = project.id;
    ids.secret = secret.id;

    const actor = { userId: a.id, userName: "Camille", workspaceId: ws.id, agent: null };
    const sheets = new Sheets(store.db);
    const sh = sheets.create(actor, { title: "Planning" });
    const row = sh.items.find((i) => i.type === "row")!;
    sheets.apply(actor, sh.sheet.id, [
      { op: "cell", row: row.id, col: "name", value: "Quai de Seine" },
      { op: "cell", row: row.id, col: "start", value: "2026-12-20" },
      { op: "cell", row: row.id, col: "who", value: [`u:${a.id}`] },
    ]);
    ids.sheet = lib.upsertItem(viewer, { kind: "sheet", ref: sh.sheet.id, title: "Planning", folderId: project.id }).id;

    const canvases = new Canvases(store.db);
    const cv = canvases.create(actor, { title: "Moodboard" });
    canvases.apply(actor, cv.canvas.id, [{ op: "put", node: { id: "n1", type: "sticky", page: "p1", x: 0, y: 0, w: 200, h: 160, text: "Lumière bleue" } }]);
    ids.board = lib.upsertItem(viewer, { kind: "board", ref: cv.canvas.id, title: "Moodboard", folderId: sub.id }).id;

    const person = { id: a.id, name: "Camille", email: a.email };
    await versions.record({ workspaceId: ws.id, kind: "write", ref: "doc_1", title: "Note", file: "doc.md", content: SAMPLE_DOC, person });
    await versions.record({ workspaceId: ws.id, kind: "deck", ref: "art_deck000001", title: "Deck", file: "deck.json", content: JSON.stringify(SAMPLE_DECK), person });
    await versions.record({ workspaceId: ws.id, kind: "page", ref: "art_page000001", title: "Affiche", file: "index.html", content: "<!doctype html><html><body><h1>Affiche</h1></body></html>", person });
    ids.doc = lib.upsertItem(viewer, { kind: "write", ref: "doc_1", title: "Note d'intention", folderId: project.id }).id;
    ids.deck = lib.upsertItem(viewer, { kind: "deck", ref: "art_deck000001", title: "Présentation", folderId: project.id }).id;
    ids.page = lib.upsertItem(viewer, { kind: "page", ref: "art_page000001", title: "Affiche", folderId: sub.id }).id;
    ids.hidden = lib.upsertItem(viewer, { kind: "write", ref: "doc_2", title: "Budget secret", folderId: secret.id }).id;

    await signInWithCode(owner, mailer, "camille@studio.test");
    await signInWithCode(partner, mailer, "nora@studio.test");
  });
  afterAll(() => close?.());

  it("lists the formats of an item and of a project", async () => {
    const r = await owner.get(`/id/api/export/${ids.sheet}`);
    const body = (await r.json()) as { kind: string; formats: { format: string; url: string }[] };
    expect(body.kind).toBe("sheet");
    expect(body.formats.map((f) => f.format)).toEqual(["xlsx", "pdf", "csv", "md"]);
    const p = (await (await owner.get(`/id/api/export/${ids.project}`)).json()) as { formats: { format: string }[] };
    expect(p.formats[0]!.format).toBe("zip");
    const page = await owner.get(`/id/export/${ids.deck}`);
    expect(await page.text()).toContain("PowerPoint");
  });

  it("downloads each brick in its formats", async () => {
    const xlsx = await owner.get(`/id/export/${ids.sheet}/xlsx`);
    expect(xlsx.headers.get("content-disposition")).toContain("Planning.xlsx");
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load((await xlsx.arrayBuffer()) as never);
    expect(wb.worksheets[0]!.getRow(2).getCell(1).value).toBe("Quai de Seine");
    expect(wb.worksheets[0]!.getRow(2).getCell(3).value).toBe("Camille");

    const docx = await owner.get(`/id/export/${ids.doc}/docx`);
    expect(docx.status).toBe(200);
    expect(strFromU8(unzipSync(new Uint8Array(await docx.arrayBuffer()))["word/document.xml"]!)).toContain("Gare du Nord");
    expect(decodeURIComponent(docx.headers.get("content-disposition")!)).toContain("Note d'intention.docx");

    const pptx = await owner.get(`/id/export/${ids.deck}/pptx`);
    expect(Object.keys(unzipSync(new Uint8Array(await pptx.arrayBuffer()))).filter((f) => /^ppt\/slides\/slide\d+\.xml$/.test(f))).toHaveLength(6);

    const md = await owner.get(`/id/export/${ids.board}/md`);
    expect(await md.text()).toContain("Lumière bleue");

    const pdf = await owner.get(`/id/export/${ids.doc}/pdf`);
    expect(pdf.headers.get("content-security-policy")).toContain("sandbox");
    const html = await pdf.text();
    expect(html).toContain("window.print()");
    expect(html).not.toContain("<script>alert");

    const page = await owner.get(`/id/export/${ids.page}/pdf`);
    expect(await page.text()).toMatch(/<h1>Affiche<\/h1><script>/);

    // Each app knows only its own id (art_…, a Doc's id): it works too.
    const byRef = await owner.get(`/id/export/art_deck000001/md`);
    expect(await byRef.text()).toContain("## 2. Le plan");
    expect((await partner.get(`/id/export/doc_2/md`)).status).toBe(404);
    expect((await owner.get(`/id/export-menu.js`)).headers.get("content-type")).toContain("javascript");

    const wrong = await owner.get(`/id/export/${ids.sheet}/pptx`);
    expect(wrong.status).toBe(400);
  });

  it("exports a whole project as a .zip that mirrors its folders", async () => {
    const r = await owner.get(`/id/export/${ids.project}/zip`);
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toBe("application/zip");
    const files = unzipSync(new Uint8Array(await r.arrayBuffer()));
    const names = Object.keys(files).sort();
    expect(names).toEqual(
      expect.arrayContaining([
        "Nuit Blanche/Sommaire.md",
        "Nuit Blanche/Planning.xlsx",
        "Nuit Blanche/Planning.csv",
        "Nuit Blanche/Note d'intention.docx",
        "Nuit Blanche/Note d'intention.md",
        "Nuit Blanche/Présentation.pptx",
        "Nuit Blanche/Présentation.md",
        "Nuit Blanche/Repérages/Moodboard.svg",
        "Nuit Blanche/Repérages/Moodboard.md",
        "Nuit Blanche/Repérages/Affiche.html",
      ]),
    );
    const summary = strFromU8(files["Nuit Blanche/Sommaire.md"]!);
    expect(summary).toContain("5 éléments");
    expect(summary).not.toContain("Budget secret");
  });

  it("keeps restricted projects closed", async () => {
    expect((await partner.get(`/id/export/${ids.secret}/zip`)).status).toBe(404);
    expect((await partner.get(`/id/export/${ids.hidden}/docx`)).status).toBe(404);
    expect((await owner.get(`/id/export/${ids.secret}/zip`)).status).toBe(200);
    expect((await new Browser(() => base).get(`/id/export/${ids.project}/zip`)).status).toBe(302);
  });
});
