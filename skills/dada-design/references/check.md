# Look before you publish

## If you can run a browser

Open the page at 320, 375, 768, 1024 and 1440px, take a picture of each, and look at them. This finds what overflows and what is too small to touch:

```js
// node check.js page.html
const { chromium } = require("playwright");
// Dada Page adds the theme when you publish. Put the values of read_theme here to see the page as people will.
const theme = `:root { --theme-bg: #fff; --theme-text: #191919; --theme-muted: #787774; --theme-accent: #2e6fd8; --theme-on-accent: #fff; --theme-line: rgba(55, 53, 47, .12);
  --theme-font-titles: Inter, system-ui, sans-serif; --theme-font-body: Inter, system-ui, sans-serif; --theme-title-weight: 700; --theme-title-tracking: -.02em }`;
// A finger lands 21px above or below the middle: does it still touch the control?
const tooSmall = () => [...document.querySelectorAll("button, input, select, textarea, summary")].filter((e) => {
  const zone = e.closest("label") ?? e;
  zone.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
  const r = zone.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
  return r.width > 2 && [-21, 21].some((d) => { const hit = document.elementFromPoint(x, y + d); return hit && !zone.contains(hit); });
}).map((e) => e.getAttribute("aria-label") || e.textContent.trim() || e.tagName);
(async () => {
  const browser = await chromium.launch();
  for (const width of [320, 375, 768, 1024, 1440]) {
    const phone = width < 768;
    const context = await browser.newContext({ viewport: { width, height: 800 }, isMobile: phone, hasTouch: phone });
    const page = await context.newPage();
    await page.goto("file://" + require("path").resolve(process.argv[2]));
    await page.evaluate((css) => document.head.prepend(Object.assign(document.createElement("style"), { textContent: css })), theme);
    await page.screenshot({ path: `page-${width}.png`, fullPage: true });
    console.log(width, await page.evaluate(() => ({
      tooWide: document.documentElement.scrollWidth > screen.width,
      wide: [...document.querySelectorAll("body *")].filter((e) => e.getBoundingClientRect().right > screen.width + 1).slice(0, 5).map((e) => e.className || e.tagName),
    })), phone ? { small: await page.evaluate(tooSmall) } : "");
    await context.close();
  }
  await browser.close();
})();
```

What scrolls in its own box (filters, a wide table) shows in `wide`: that is fine when `tooWide` is false. What appears on scroll is not in the picture: scroll first, or look at it screen by screen.

## If you cannot

Reread the CSS: widths in pixels, `100vw`, `100vh`, `white-space: nowrap`, a grid without `minmax(0, …)`. Then tell the person that you did not see the page.

## Try to break it

- A name of 60 characters, an e-mail with no space, a name of one letter.
- An empty list, one item, 200 items.
- 0, 1 and 1 250 000.
- An image that does not load.
- The text at 200% in the browser.
- The keyboard alone: Tab, Enter, Escape. You always see where you are.

## Look at the picture as they will

1. In three seconds, do you see what the page is and what to do?
2. Is there one main button, or do several fight?
3. Do things that go together sit together, and line up?
4. On the phone, is the first screen useful, or only a title and a menu?
5. On the computer, is the width used, or is it a phone page in the middle?
6. Remove one box, one line or one colour. Is it better? Then keep it out.

## Last

- The `viewport` tag and a `<title>` are there.
- No outside script, style or font.
- Real content only: nothing invented, nothing left as "Lorem ipsum".
- The page follows what they asked, word for word, and their corrections on earlier pages.
