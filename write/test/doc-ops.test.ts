import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { BlockNotFound, PageNotFound, addPage, deleteBlocks, listPages, prepareInsert, prepareReplace, readDocument, removePage, renamePage } from "../server/doc-ops.js";

const texts = async (doc: Y.Doc) => (await readDocument(doc)).outline.map((b) => b.text);

describe("doc-ops", () => {
  it("adds, rewrites and deletes blocks without touching the others", async () => {
    const doc = new Y.Doc();
    (await prepareInsert("# A\n\nun\n\ndeux", { at: "end" })).apply(doc);
    expect(await texts(doc)).toEqual(["A", "un", "deux"]);

    const [a, un, deux] = (await readDocument(doc)).outline.map((b) => b.id);
    (await prepareInsert("entre", { at: "after", blockId: a! })).apply(doc);
    expect(await texts(doc)).toEqual(["A", "entre", "un", "deux"]);

    (await prepareReplace(un!, "UN")).apply(doc);
    deleteBlocks(doc, [deux!]);
    const outline = (await readDocument(doc)).outline;
    expect(outline.map((b) => b.text)).toEqual(["A", "entre", "UN"]);
    expect(outline[0]!.id).toBe(a); // untouched block keeps its identity
  });

  it("reports unknown block ids", async () => {
    const doc = new Y.Doc();
    (await prepareInsert("x", { at: "end" })).apply(doc);
    const r = await prepareReplace("missing", "y");
    expect(() => r.apply(doc)).toThrow(BlockNotFound);
  });

  it("keeps each page's text apart", async () => {
    const doc = new Y.Doc();
    (await prepareInsert("sur la page 1", { at: "end" })).apply(doc);
    const page = addPage(doc, "Annexe");
    (await prepareInsert("sur l'annexe", { at: "end" }, page.id)).apply(doc);
    expect(listPages(doc).map((p) => p.title)).toEqual(["Page 1", "Annexe"]);
    expect(await texts(doc)).toEqual(["sur la page 1"]);
    expect((await readDocument(doc, page.id)).outline.map((b) => b.text)).toEqual(["sur l'annexe"]);

    renamePage(doc, page.id, "Références");
    expect(listPages(doc)[1]!.title).toBe("Références");
    removePage(doc, page.id);
    expect(listPages(doc).map((p) => p.id)).toEqual(["main"]);
    await expect(readDocument(doc, page.id)).rejects.toThrow(PageNotFound);
    expect(() => removePage(doc, "main")).toThrow();
  });
});

describe("documentCover", () => {
  it("finds the first picture, else the first words", async () => {
    const { documentCover, setTitle } = await import("../server/doc-ops.js");
    const doc = new Y.Doc();
    setTitle(doc, "Note d'intention");
    (await prepareInsert("# Le film\n\nUne horloge qui veille.\n\nDeuxième idée.", { at: "end" })).apply(doc);
    const words = documentCover(doc);
    expect(words).toMatchObject({ title: "Note d'intention", image: null, video: null });
    expect(words.lines).toEqual(["Le film", "Une horloge qui veille.", "Deuxième idée."]);
    (await prepareInsert("![Décor](https://img.example/decor.jpg)", { at: "end" })).apply(doc);
    expect(documentCover(doc).image).toBe("https://img.example/decor.jpg");
  });
});
