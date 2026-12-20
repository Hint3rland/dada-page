import { describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import * as Y from "yjs";
import { prepareInsert, readDocument } from "../server/doc-ops.js";
import { History } from "../server/history.js";

describe("history", () => {
  it("groups changes into versions with their authors, and restores an old one", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "dw-hist-"));
    const doc = new Y.Doc();
    (await prepareInsert("Premier jet.", { at: "end" })).apply(doc);
    const history = new History(dir, async () => doc);
    await history.ensureStart("doc-0001", doc);

    (await prepareInsert("Ajout de Léa.", { at: "end" })).apply(doc);
    history.noteChange("doc-0001", "Léa", false);
    history.noteChange("doc-0001", "Claude", true);
    const v = await history.flush("doc-0001");
    expect(v?.authors).toEqual([{ name: "Léa", agent: false }, { name: "Claude", agent: true }]);

    const list = await history.list("doc-0001");
    expect(list.map((x) => x.reason)).toEqual(["start", "edit"]);
    const preview = await history.preview("doc-0001", list[0]!.id);
    expect(preview?.pages[0]!.html).toContain("Premier jet.");
    expect(preview?.pages[0]!.html).not.toContain("Ajout de Léa.");

    const restored = await history.restore("doc-0001", list[0]!.id, doc, "Malik");
    expect(restored).toMatchObject({ reason: "restore", restored: list[0]!.id, authors: [{ name: "Malik", agent: false }] });
    expect((await readDocument(doc)).markdown).not.toContain("Ajout de Léa.");
    // Nothing is lost: the text before the restore is a version too.
    const after = await history.list("doc-0001");
    expect(after.map((x) => x.reason)).toEqual(["start", "edit", "before-restore", "restore"]);
    const kept = await history.preview("doc-0001", after[2]!.id);
    expect(kept?.pages[0]!.html).toContain("Ajout de Léa.");
  });
});
