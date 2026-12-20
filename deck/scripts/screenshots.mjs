// Screenshots of a deck page: the reading view, a few slides in present mode, and mobile.
// Usage: node scripts/screenshots.mjs <deck.html> <out-dir>
import { createRequire } from "node:module";
const { chromium } = createRequire(import.meta.url)("playwright");
import path from "node:path";
import fs from "node:fs";

const [file = "examples/demo.html", out = "examples/screens"] = process.argv.slice(2);
fs.mkdirSync(out, { recursive: true });
const url = "file://" + path.resolve(file);
const browser = await chromium.launch();

const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
await page.goto(url);
await page.waitForTimeout(400);
await page.screenshot({ path: `${out}/lecture.png` });
await page.screenshot({ path: `${out}/lecture-complete.png`, fullPage: true });

const ids = await page.$$eval(".frame", (fs) => fs.map((f) => f.dataset.id));
await page.keyboard.press("p");
for (const [i, id] of ids.entries()) {
  await page.evaluate((i) => {
    const e = new KeyboardEvent("keydown", { key: i === 0 ? "Home" : "ArrowRight" });
    document.dispatchEvent(e);
  }, i);
  await page.waitForTimeout(350);
  await page.screenshot({ path: `${out}/slide-${String(i + 1).padStart(2, "0")}-${id}.png` });
}
await page.keyboard.press("n");
await page.waitForTimeout(300);
await page.screenshot({ path: `${out}/presenter-notes.png` });
await page.close();

const phone = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
await phone.goto(url);
await phone.waitForTimeout(300);
await phone.screenshot({ path: `${out}/mobile.png` });
await browser.close();
console.log("screenshots in", out);
