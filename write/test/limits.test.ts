import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import type { Right } from "../server/access.js";
import { pmSchema, prepareInsert, readDocument } from "../server/doc-ops.js";
import { mayApply } from "../server/limits.js";
import { resolveSuggestions, suggestEdit } from "../server/suggestions.js";

const COMMENT = new Set<Right>(["view", "comment"]);
const SUGGEST = new Set<Right>(["view", "comment", "propose"]);
const EDIT = new Set<Right>(["view", "comment", "propose", "edit"]);

/** A document, and what each person may send of a change made on their own copy. */
const setup = async () => {
  const doc = new Y.Doc();
  doc.getMap("meta").set("title", "Contrat");
  (await prepareInsert("# Titre\n\nLe chat dort sur le **canapé**.\n\nFin", { at: "end" })).apply(doc);
  const ids = (await readDocument(doc)).outline.map((b) => b.id);
  const mine = () => {
    const copy = new Y.Doc();
    Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc));
    return copy;
  };
  const answers = (change: (d: Y.Doc) => void) => {
    const copy = mine();
    change(copy);
    const update = Y.encodeStateAsUpdate(copy, Y.encodeStateVector(doc));
    return { comment: mayApply(doc, update, COMMENT, pmSchema()), suggest: mayApply(doc, update, SUGGEST, pmSchema()), edit: mayApply(doc, update, EDIT, pmSchema()) };
  };
  return { doc, ids, mine, answers };
};
/** The first text that holds these words. */
const textWith = (doc: Y.Doc, words: string): Y.XmlText => {
  const look = (n: unknown): Y.XmlText | undefined => (n instanceof Y.XmlText ? (n.toString().includes(words) ? n : undefined) : (n as Y.XmlElement).toArray().map(look).find(Boolean));
  return look(doc.getXmlFragment("document-store"))!;
};
const NONE = { comment: false, suggest: false, edit: true };
const ALL = { comment: true, suggest: true, edit: true };

describe("what someone who may not edit sends to a document", () => {
  it("may be a comment, in the text and beside it", async () => {
    const { answers } = await setup();
    expect(answers((d) => void d.getMap("threads").set("t1", "Bien"))).toEqual(ALL);
    expect(answers((d) => textWith(d, "chat").format(3, 4, { comment: { threadId: "t1", orphan: false } }))).toEqual(ALL);
    expect(answers(() => {})).toEqual(ALL);
  });

  it("is never a change of the text, the title, the tabs or the fonts", async () => {
    const { answers } = await setup();
    expect(answers((d) => textWith(d, "chat").insert(3, "gros "))).toEqual(NONE);
    expect(answers((d) => textWith(d, "chat").delete(3, 4))).toEqual(NONE);
    expect(answers((d) => textWith(d, "chat").format(3, 4, { bold: {} }))).toEqual(NONE);
    expect(answers((d) => (d.getXmlFragment("document-store").get(0) as Y.XmlElement).delete(1, 1))).toEqual(NONE);
    expect(answers((d) => void d.getMap("meta").set("title", "Autre"))).toEqual(NONE);
    expect(answers((d) => void d.getMap("meta").set("font_body", "Autre"))).toEqual(NONE);
    expect(answers((d) => d.getArray("pages").push([{ id: "p2" }]))).toEqual(NONE);
    expect(answers((d) => void d.getMap("ailleurs").set("x", 1))).toEqual(NONE);
    // Nor with a comment to hide it.
    expect(answers((d) => (d.getMap("threads").set("t1", "Bien"), textWith(d, "chat").insert(0, "x")))).toEqual(NONE);
  });

  it("may be a suggestion, for whoever may suggest", async () => {
    const { answers, ids } = await setup();
    const suggest = (d: Y.Doc) => suggestEdit(d, pmSchema(), "main", ids[1]!, "chat", "chien", "Paul");
    expect(answers((d) => void suggest(d))).toEqual({ comment: false, suggest: true, edit: true });
    expect(answers((d) => (suggest(d), textWith(d, "Fin").insert(0, "x")))).toEqual(NONE);
  });

  it("does not accept a suggestion, but may take it back", async () => {
    const { doc, answers, ids } = await setup();
    const id = suggestEdit(doc, pmSchema(), "main", ids[1]!, "chat", "chien", "Paul");
    expect(answers((d) => void resolveSuggestions(d, pmSchema(), ["main"], true, id))).toEqual(NONE);
    expect(answers((d) => void resolveSuggestions(d, pmSchema(), ["main"], false, id))).toEqual({ comment: false, suggest: true, edit: true });
  });

  it("is refused when it hides a part that has not come yet", async () => {
    const { doc, mine } = await setup();
    const copy = mine();
    const start = Y.encodeStateVector(copy);
    copy.getMap("meta").set("title", "Autre");
    const between = Y.encodeStateVector(copy);
    copy.getMap("meta").set("title", "Encore");
    expect(Y.encodeStateAsUpdate(copy, start).length).toBeGreaterThan(0);
    expect(mayApply(doc, Y.encodeStateAsUpdate(copy, between), SUGGEST, pmSchema())).toBe(false);
  });

  it("is nothing at all for whoever only reads", async () => {
    const { doc, mine } = await setup();
    const copy = mine();
    copy.getMap("threads").set("t1", "Bien");
    expect(mayApply(doc, Y.encodeStateAsUpdate(copy), new Set<Right>(["view"]), pmSchema())).toBe(false);
  });
});
