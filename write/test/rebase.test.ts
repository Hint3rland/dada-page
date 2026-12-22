import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import * as Y from "yjs";
import { linkRewriter, rebaseDocs } from "../server/rebase.js";

/** The whole Dada Page changed address: links in live documents and in kept versions follow, the text does not change. */
it("changes links in documents and versions, and leaves what it cannot read", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "write-rebase-"));
  const doc = new Y.Doc();
  const text = new Y.XmlText();
  const block = new Y.XmlElement("paragraph");
  block.insert(0, [text]);
  doc.getXmlFragment("document-store").insert(0, [block]);
  text.insert(0, "ici", { link: { href: "https://pages.example.com/id/a" } });
  text.insert(3, " https://pages.example.com", {});
  block.setAttribute("url", `https://${"ab12".repeat(8)}.example-pages.com/i.png`);
  fs.mkdirSync(path.join(dir, "history", "doc-1"), { recursive: true });
  for (const f of ["doc-1.ydoc", "history/doc-1/v1.ydoc"]) fs.writeFileSync(path.join(dir, f), Y.encodeStateAsUpdate(doc));
  fs.writeFileSync(path.join(dir, "broken.ydoc"), "nope");

  const r = rebaseDocs(dir, linkRewriter({ domain: "pages.example.com", content: "example-pages.com" }, { domain: "new.example.org", content: "new-pages.org" }));
  expect(r).toEqual({ changed: 2, unread: ["broken.ydoc"] });
  for (const f of ["doc-1.ydoc", "history/doc-1/v1.ydoc"]) {
    const after = new Y.Doc();
    Y.applyUpdate(after, new Uint8Array(fs.readFileSync(path.join(dir, f))));
    const shown = after.getXmlFragment("document-store").toString();
    expect(shown).toContain("https://new.example.org/id/a");
    expect(shown).toContain(`https://${"ab12".repeat(8)}.new-pages.org/i.png`);
  }
});
