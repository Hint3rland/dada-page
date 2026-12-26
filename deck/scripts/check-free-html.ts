/**
 * Checks in a real browser that the texts of a free HTML slide can be edited by hand,
 * and that the rest of the slide is saved as the agent wrote it.
 *   npm run check:free-html [-- /tmp/shot.png]     (needs Playwright)
 */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { applyOps, normalizeDeck, renderEditorPage, type DeckOp } from "../src/index.js";

const { chromium } = createRequire(import.meta.url)("playwright") as any;

const html = `<div style="position:absolute;inset:0;padding:3.4cqw 5cqw 0;box-sizing:border-box"><div style="font-size:1.15cqw;opacity:.6">2. Le storyboard</div><div style="font-size:2.7cqw;font-weight:700">Camille raconte le film</div><div style="display:flex;gap:2cqw"><div style="width:30cqw"><svg viewBox="0 0 90 40" style="display:block;width:100%"><rect width="90" height="40" fill="#ccd"></rect><text x="5" y="20">Dessin</text></svg><div style="margin-top:.6cqw"><b>1. La vallée</b><br>Au petit matin</div></div><div style="flex:1"><p style="margin:0 0 1cqw">Une lumière <i>part</i> des Alpes.</p>Texte seul <div>Dernier bloc</div></div></div></div>`;
const rewritten = `<div class="n">Avant</div><script>document.querySelector('.n').innerHTML='<p>Un</p><p>Deux</p>'</script>`;
let deck = normalizeDeck({
  title: "Essai",
  slides: [
    { id: "libre", layout: "html", html, notes: "Une note" },
    { id: "script", layout: "html", html: rewritten },
    { id: "liste", layout: "bullets", title: "Une liste", bullets: ["Un", "Deux"] },
  ],
});
let version = 1;
const saves: DeckOp[][] = [];
const slide = (id: string) => deck.slides.find((s) => s.id === id)!;

const server = createServer((req, res) => {
  if (req.method !== "POST") {
    res.setHeader("content-type", "text/html; charset=utf-8");
    return res.end(renderEditorPage({ deck, versionId: `v${version}`, saveUrl: "/save", commentUrl: "/comment" }));
  }
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    const data = JSON.parse(body);
    if (req.url === "/save") {
      assert.equal(data.base_version, `v${version}`);
      saves.push(data.edits);
      deck = applyOps(deck, data.edits);
      version++;
    } else comments.push(data);
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ version_number: version, version_id: `v${version}` }));
  });
});
const comments: any[] = [];
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  page.setDefaultTimeout(5000);
  const errors: string[] = [];
  page.on("pageerror", (e: Error) => errors.push(e.message));
  await page.goto(`http://127.0.0.1:${(server.address() as any).port}/`);
  const f = page.frameLocator("#deck");
  const text = (t: string) => f.locator("#slide-libre .free [data-f]", { hasText: t });
  const saved = async (n: number) => {
    for (let i = 0; i < 100 && saves.length < n; i++) await page.waitForTimeout(50);
    assert.equal(saves.length, n);
    await f.locator(".status", { hasText: "Enregistré" }).waitFor();
  };
  await f.locator("html.editing").waitFor();
  assert.equal(await f.locator("#slide-libre .free [data-f]").count(), 6);
  assert.equal(await f.locator("#slide-libre .free svg [data-f]").count(), 0);

  // One text changes; every other character of the slide stays.
  await text("Camille raconte").click();
  await page.keyboard.press("End");
  await page.keyboard.type(" en sept plans");
  if (process.argv[2]) await page.screenshot({ path: process.argv[2] });
  await saved(1);
  let want = html.replace("raconte le film", "raconte le film en sept plans");
  assert.equal(slide("libre").html, want);

  // Loose words beside a block, then Enter: a new line, not a new block.
  await text("Texte seul").click();
  await page.keyboard.press("End");
  await page.keyboard.type("!");
  await page.keyboard.press("Enter");
  await page.keyboard.type("<b>suite");
  await saved(2);
  assert.match(slide("libre").html!, /<span>Texte seul ?!<br>&lt;b&gt;suite<\/span><div>Dernier bloc<\/div>/);
  assert.ok(!/data-f|contenteditable/.test(slide("libre").html!));

  // An emptied text does not shift the others.
  await text("2. Le storyboard").click({ clickCount: 3 });
  await page.keyboard.press("Backspace");
  await saved(3);
  await text("Dernier bloc").click();
  await page.keyboard.press("End");
  await page.keyboard.type(" final");
  await saved(4);
  assert.match(slide("libre").html!, /opacity:\.6"><\/div>/);
  assert.match(slide("libre").html!, /<div>Dernier bloc final<\/div>/);

  // Undo, twice.
  await f.locator("[data-act=undo]").click();
  await saved(5);
  await f.locator("[data-act=undo]").click();
  await saved(6);
  assert.match(slide("libre").html!, /2\. Le storyboard/);
  assert.match(slide("libre").html!, /<div>Dernier bloc<\/div>/);
  // Still editable after an undo.
  await text("part").click();
  await page.keyboard.press("End");
  await page.keyboard.type(" Oui.");
  await saved(7);
  assert.match(slide("libre").html!, /Une lumière <i>part<\/i> des Alpes\. Oui\./);

  // Notes alone do not touch the slide's HTML.
  await f.locator(".notesbar .t").click();
  await page.keyboard.type("x");
  await saved(8);
  assert.deepEqual(Object.keys((saves[7][0] as any).fields), ["notes"]);

  // A comment on a free text points at the slide.
  await text("Dernier bloc").click();
  await f.locator("[data-fmt=comment]").click();
  await page.keyboard.type("À revoir");
  await page.keyboard.press("Enter");
  await f.locator(".toast", { hasText: "Commentaire" }).waitFor();
  assert.equal(comments[0].selector, "#slide-libre > section");
  assert.equal(comments[0].quote, "Dernier bloc");

  // A slide rewritten by its own script stays as it is; ordinary slides still work.
  assert.equal(await f.locator("#slide-script .free [data-f]").count(), 0);
  await page.goto("about:blank");
  await page.goto(`http://127.0.0.1:${(server.address() as any).port}/#liste`);
  await f.locator("#slide-liste [data-f='bullets.1']").click();
  await page.keyboard.press("End");
  await page.keyboard.type(" et demi");
  await saved(9);
  assert.deepEqual(slide("liste").bullets, ["Un", "Deux et demi"]);
  assert.deepEqual(errors, []);
  console.log("ok: free HTML slides can be edited by hand");
} finally {
  await browser.close();
  server.close();
}
