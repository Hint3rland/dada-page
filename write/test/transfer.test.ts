import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { addPage, prepareInsert, readDocument, setTitle } from "../server/doc-ops.js";
import { importedState, linkRewriter, packDoc, rehost, replaceAll, unpackDoc } from "../server/transfer.js";

describe("sending a document to another organisation", () => {
  it("rewrites links on every page, keeps the text and drops the old folder", async () => {
    const doc = new Y.Doc();
    setTitle(doc, "Note de Camille");
    doc.getMap("meta").set("folder_id", "fld_old");
    (await prepareInsert("Voir [le deck](https://nord.example.com/id/library/go/itm_old1) et le texte itm_old1.", { at: "end" })).apply(doc);
    const annexe = addPage(doc, "Annexe");
    (await prepareInsert("[Repérages](https://nord.example.com/p/art_old2)", { at: "end" }, annexe.id)).apply(doc);

    const map = new Map([
      ["https://nord.example.com/id/library/go/itm_old1", "https://sud.example.com/id/library/go/itm_new1"],
      ["art_old2", "art_new2"],
      ["https://nord.example.com", "https://sud.example.com"],
    ]);
    const { state, changed } = importedState(Y.encodeStateAsUpdate(doc), map);
    expect(changed).toBe(2);
    const copy = new Y.Doc();
    Y.applyUpdate(copy, state);
    const first = await readDocument(copy);
    expect(first.markdown).toContain("https://sud.example.com/id/library/go/itm_new1");
    // Plain text is the person's words: only links change.
    expect(first.markdown).toContain("le texte itm_old1");
    expect((await readDocument(copy, annexe.id)).markdown).toContain("https://sud.example.com/p/art_new2");
    expect(copy.getMap("meta").get("folder_id")).toBeUndefined();
    expect(first.title).toBe("Note de Camille");
  });

  it("packs a document and its settings in one body", () => {
    const body = packDoc({ title: "Léa", replace: { a: "b" } }, new Uint8Array([1, 2, 3]));
    const back = unpackDoc(body)!;
    expect(back.meta).toEqual({ title: "Léa", replace: { a: "b" } });
    expect([...back.state]).toEqual([1, 2, 3]);
    expect(unpackDoc(Buffer.from([0, 0]))).toBeNull();
  });

  it("replaces the longest match first", () => {
    expect(replaceAll("https://a.test/p/x1 x1", new Map([["x1", "y1"], ["https://a.test", "https://b.test"]]))).toBe("https://b.test/p/y1 y1");
  });

  it("moves the first organisation's address only for what travelled", async () => {
    const ids = new Set(["0ebcce1b-d302", "fld_new-0001", "mit_new00000000000000"]);
    const from = "https://nord.example.com";
    const to = "https://sud.example.com";
    // A link to a doc that travelled (its id is already the new one), written with %3A.
    expect(rehost(`${from}/review?doc=write%3A0ebcce1b-d302&amp;folder=fld_new-0001`, from, to, ids)).toBe(`${to}/review?doc=write%3A0ebcce1b-d302&amp;folder=fld_new-0001`);
    expect(rehost(`${from}/id/mediatheque/m/mit_new00000000000000?view=all`, from, to, ids)).toBe(`${to}/id/mediatheque/m/mit_new00000000000000?view=all`);
    // Something that stayed keeps its address, and so does the bare host.
    expect(rehost(`${from}/id/library/go/fld_stayed-01 ${from}`, from, to, ids)).toBe(`${from}/id/library/go/fld_stayed-01 ${from}`);
    // Another host that only starts the same way is left alone.
    expect(rehost("https://nord.example.com.evil.test/x/0ebcce1b-d302", from, to, ids)).toBe("https://nord.example.com.evil.test/x/0ebcce1b-d302");

    const doc = new Y.Doc();
    (await prepareInsert(`[Plan](${from}/review?doc=write%3Aold0-0001&folder=fld_old-0001)`, { at: "end" })).apply(doc);
    const rewrite = linkRewriter(new Map([["old0-0001", "0ebcce1b-d302"], ["fld_old-0001", "fld_new-0001"]]), { from, to, ids: [...ids] });
    const { state } = importedState(Y.encodeStateAsUpdate(doc), rewrite);
    const copy = new Y.Doc();
    Y.applyUpdate(copy, state);
    expect((await readDocument(copy)).markdown).toContain(`${to}/review?doc=write%3A0ebcce1b-d302&folder=fld_new-0001`);
  });
});
