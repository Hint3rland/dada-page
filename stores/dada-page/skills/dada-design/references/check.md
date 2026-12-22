# Look before you publish

## If you can run a browser

Open the page at 320, 375, 768, 1024 and 1440px, take a picture of each, and look at them. This finds what overflows and what is too small to touch:

```js
// node check.js page.html
const { chromium } = require("playwright");
(async () => {
  const browser = await chromium.launch();
  for (const width of [320, 375, 768, 1024, 1440]) {
    const phone = width < 768;
    const context = await browser.newContext({ viewport: { width, height: 800 }, isMobile: phone, hasTouch: phone });
    const page = await context.newPage();
    await page.goto("file://" + require("path").resolve(process.argv[2]));
    await page.screenshot({ path: `page-${width}.png`, fullPage: true });
    console.log(width, await page.evaluate((phone) => ({
      tooWide: document.documentElement.scrollWidth > screen.width,
      wide: [...document.querySelectorAll("body *")].filter((e) => e.getBoundingClientRect().right > screen.width + 1).slice(0, 5).map((e) => e.className || e.tagName),
      small: phone ? [...document.querySelectorAll("button, input, select, textarea, summary")].filter((e) => { const r = (e.closest("label") ?? e).getBoundingClientRect(); return r.width && r.height < 43.5; }).map((e) => e.textContent.trim() || e.tagName) : [],
    }), phone));
    await context.close();
  }
  await browser.close();
})();
```

What scrolls in its own box (filters, a wide table) shows in `wide`: that is fine when `tooWide` is false.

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
