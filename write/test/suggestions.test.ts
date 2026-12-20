import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { pmSchema, prepareInsert, readDocument } from "../server/doc-ops.js";
import { listSuggestions, resolveSuggestions, suggestEdit } from "../server/suggestions.js";

const setup = async () => {
  const doc = new Y.Doc();
  (await prepareInsert("# Titre\n\nLe chat dort sur le canapé.\n\nFin", { at: "end" })).apply(doc);
  const ids = (await readDocument(doc)).outline.map((b) => b.id);
  return { doc, ids };
};

describe("suggestions", () => {
  it("lets the agent suggest an edit, then accept it", async () => {
    const { doc, ids } = await setup();
    const id = suggestEdit(doc, pmSchema(), "main", ids[1]!, "chat", "chien", "Claude");
    expect(id).not.toBe("");
    const list = listSuggestions(doc, pmSchema(), ["main"]);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ kind: "replacement", inserted: "chien", deleted: "chat", by: "Claude", block_id: ids[1] });
    // Until accepted, the block identity is kept and the text holds both.
    const before = (await readDocument(doc)).outline;
    expect(before.map((b) => b.id)).toEqual(ids);
    expect(resolveSuggestions(doc, pmSchema(), ["main"], true, id)).toBe(1);
    const after = (await readDocument(doc)).outline;
    expect(after[1]!.text).toBe("Le chien dort sur le canapé.");
    expect(after.map((b) => b.id)).toEqual(ids);
    expect(listSuggestions(doc, pmSchema(), ["main"])).toHaveLength(0);
    expect(doc.getMap("suggestions").size).toBe(0);
  });

  it("rejects all suggestions", async () => {
    const { doc, ids } = await setup();
    suggestEdit(doc, pmSchema(), "main", ids[1]!, "sur le canapé", "", "Claude");
    suggestEdit(doc, pmSchema(), "main", ids[2]!, "Fin", "La fin", "Claude");
    expect(listSuggestions(doc, pmSchema(), ["main"])).toHaveLength(2);
    resolveSuggestions(doc, pmSchema(), ["main"], false);
    const after = (await readDocument(doc)).outline.map((b) => b.text);
    expect(after).toEqual(["Titre", "Le chat dort sur le canapé.", "Fin"]);
  });
});
