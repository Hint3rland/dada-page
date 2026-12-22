/**
 * Makes the PNG icons (assets/icons/<name>.png, 256 x 256) from the SVGs in src/icons.ts.
 * Run it again after changing a drawing: npx tsx scripts/make-icons.mts (needs Playwright's Chromium).
 */
// @ts-ignore Playwright is not a dependency of the connector: install it, or use a machine that has it.
import { chromium } from "playwright";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ICON_NAMES, iconSvg } from "../src/icons.js";

const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "assets", "icons");
await fs.mkdir(OUT, { recursive: true });
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 256, height: 256 }, deviceScaleFactor: 1 });
for (const name of ICON_NAMES) {
  const svg = iconSvg(name).replace("<svg ", '<svg width="256" height="256" ');
  await page.setContent(`<html><body style="margin:0;background:transparent">${svg}</body></html>`);
  await page.locator("svg").screenshot({ path: path.join(OUT, `${name}.png`), omitBackground: true });
}
await browser.close();
console.log(`icons in ${OUT}`);
