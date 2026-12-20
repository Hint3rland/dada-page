import { describe, expect, it } from "vitest";
import { applyOps, DeckError, extractDeck, normalizeDeck, outline, renderDeck, renderEditorPage } from "../src/index.js";
import { inline } from "../src/markup.js";
import { demo } from "../examples/demo.js";

const small = {
  title: "Test",
  slides: [
    { id: "a", layout: "title" as const, title: "Hello" },
    { id: "b", layout: "bullets" as const, title: "List", bullets: ["one", "two"] },
  ],
};

describe("normalizeDeck", () => {
  it("fills defaults and keeps ids", () => {
    const d = normalizeDeck(small);
    expect(d.theme).toBe("clair");
    expect(d.lang).toBe("fr");
    expect(d.slides.map((s) => s.id)).toEqual(["a", "b"]);
  });

  it("gives missing or duplicate ids a fresh one", () => {
    const d = normalizeDeck({ title: "T", slides: [{ layout: "title" }, { id: "x", layout: "quote" }, { id: "x", layout: "quote" }] });
    const ids = d.slides.map((s) => s.id);
    expect(new Set(ids).size).toBe(3);
    expect(ids[1]).toBe("x");
  });

  it("refuses unknown layouts, themes and unsafe images", () => {
    expect(() => normalizeDeck({ title: "T", slides: [{ layout: "nope" as any }] })).toThrow(DeckError);
    expect(() => normalizeDeck({ ...small, theme: "pink" as any })).toThrow(/theme/);
    expect(() => normalizeDeck({ title: "T", slides: [{ layout: "image", image: "javascript:alert(1)" }] })).toThrow(/https/);
    expect(() => normalizeDeck({ title: "T", slides: [] })).toThrow(/at least one/);
  });
});

describe("applyOps", () => {
  const deck = normalizeDeck(small);

  it("updates one slide and leaves the others", () => {
    const d = applyOps(deck, [{ op: "update_slide", id: "b", fields: { title: "New list" } }]);
    expect(d.slides[1].title).toBe("New list");
    expect(d.slides[1].bullets).toEqual(["one", "two"]);
    expect(deck.slides[1].title).toBe("List");
  });

  it("removes a field sent as an empty string", () => {
    const d = applyOps(deck, [{ op: "update_slide", id: "b", fields: { title: "" } }]);
    expect(d.slides[1].title).toBeUndefined();
  });

  it("inserts, moves and deletes", () => {
    let d = applyOps(deck, [{ op: "insert_slide", after: "a", slide: { id: "c", layout: "quote", quote: "Q" } }]);
    expect(d.slides.map((s) => s.id)).toEqual(["a", "c", "b"]);
    d = applyOps(d, [{ op: "move_slide", id: "a" }]);
    expect(d.slides.map((s) => s.id)).toEqual(["c", "b", "a"]);
    d = applyOps(d, [{ op: "move_slide", id: "a", after: null }]);
    expect(d.slides.map((s) => s.id)).toEqual(["a", "c", "b"]);
    d = applyOps(d, [{ op: "delete_slide", id: "c" }]);
    expect(d.slides.map((s) => s.id)).toEqual(["a", "b"]);
  });

  it("changes the theme", () => {
    expect(applyOps(deck, [{ op: "set_deck", theme: "nuit" }]).theme).toBe("nuit");
  });

  it("explains a missing slide", () => {
    expect(() => applyOps(deck, [{ op: "delete_slide", id: "zz" }])).toThrow(/no slide with id "zz"/);
  });
});

describe("renderDeck", () => {
  it("makes one self-contained page that carries its own data", () => {
    const html = renderDeck(demo);
    expect(html.startsWith("<!DOCTYPE html>")).toBe(true);
    expect(html).not.toMatch(/<script[^>]+src=/);
    expect(html).not.toMatch(/<link[^>]+stylesheet/);
    expect(extractDeck(html)).toEqual(normalizeDeck(demo));
  });

  it("gives every slide a stable anchor for comments", () => {
    const html = renderDeck(small);
    expect(html).toContain('id="slide-a"');
    expect(html).toContain('id="slide-b"');
  });

  it("escapes slide text", () => {
    const html = renderDeck({ title: "<b>x</b>", slides: [{ layout: "title", title: "<script>alert(1)</script>" }] });
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).toContain("&lt;script&gt;");
  });

  it("keeps the embedded data safe inside its script tag", () => {
    const html = renderDeck({ title: "T", slides: [{ layout: "title", title: "</script><script>x()</script>" }] });
    expect(extractDeck(html)?.slides[0].title).toBe("</script><script>x()</script>");
  });

  it("returns null for a page that is not a deck", () => {
    expect(extractDeck("<html><body>hi</body></html>")).toBeNull();
  });
});

describe("inline text", () => {
  it("formats bold, italic, code and safe links only", () => {
    expect(inline("**a** *b* `c`")).toBe("<strong>a</strong> <em>b</em> <code>c</code>");
    expect(inline("[x](https://e.com)")).toContain('href="https://e.com"');
    expect(inline("[x](javascript:alert(1))")).not.toContain("href");
  });
});

describe("outline", () => {
  it("lists slides with their ids", () => {
    expect(outline(normalizeDeck(small))).toContain("2. [b] bullets: List");
  });
});

describe("editing", () => {
  it("marks editable fields and only shows the edit bar when editing is on", () => {
    const view = renderDeck(demo);
    expect(view).toContain('data-f="title"');
    expect(view).not.toMatch(/<html[^>]*data-save-url/);
    const edit = renderDeck(demo, { edit: { saveUrl: "parent", baseVersion: "v1" } });
    expect(edit).toContain('data-save-url="parent"');
    expect(edit).toContain('data-base-version="v1"');
  });

  it("wraps the deck in a sandboxed frame without the app's origin", () => {
    const page = renderEditorPage({ deck: normalizeDeck(demo), versionId: "v1", saveUrl: "/id/deck/art_x/save" });
    expect(page).toContain('sandbox="allow-scripts');
    expect(page).not.toContain("allow-same-origin");
    expect(page).toContain("/id/deck/art_x/save");
  });
});

describe("team themes", () => {
  const FILES = "https://pages.example.com/id/theme-files";
  const logo = `${FILES}/${"a".repeat(40)}.png`;
  const font = `${FILES}/${"b".repeat(40)}.woff2`;
  const theme = {
    id: "thm_client_a",
    name: "Client A",
    version: 3,
    spec: {
      base: "papier" as const,
      colors: { background: "#FFFDF8", text: "#111111", muted: "#666666", accent: "#FF5500", on_accent: "#FFFFFF", line: "rgba(0,0,0,.1)", chart: ["#FF5500", "#111111"] },
      fonts: { titles: "Brand Serif", body: "Inter", files: [{ family: "Brand Serif", url: font, weight: "400 700" }] },
      logo: { url: logo, place: "bottom-right" as const },
    },
  };

  it("keeps the theme frozen in the deck and renders it with embedded files", () => {
    const d = normalizeDeck({ ...small, theme: theme.id, theme_data: theme });
    expect(d.theme_data?.version).toBe(3);
    const html = renderDeck(d, { assets: { [logo]: "data:image/png;base64,AAAA", [font]: "data:font/woff2;base64,BBBB" } });
    expect(html).toContain('data-theme="papier"');
    expect(html).toContain("--accent:#FF5500");
    expect(html).toContain('--display:"Brand Serif"');
    expect(html).toContain("--chart-1:#FF5500");
    expect(html).toContain('src:url("data:font/woff2;base64,BBBB")');
    expect(html).toContain('class="brand" data-place="bottom-right" src="data:image/png;base64,AAAA"');
    expect(html).not.toContain(logo.slice(0, 40) + '" alt');
    // Read back from the page: the theme comes with it.
    expect(extractDeck(html)?.theme_data).toEqual(theme);
    expect(outline(d)).toContain("Client A, version 3");
  });

  it("refuses a team theme without its data, or with unsafe values", () => {
    expect(() => normalizeDeck({ ...small, theme: "thm_x" })).toThrow(/team theme/);
    const evil = structuredClone(theme);
    evil.spec.colors.accent = "red;}body{display:none";
    expect(() => normalizeDeck({ ...small, theme: theme.id, theme_data: evil })).toThrow(/colour/);
    const elsewhere = structuredClone(theme);
    elsewhere.spec.logo.url = "https://evil.example/x.png";
    expect(() => normalizeDeck({ ...small, theme: theme.id, theme_data: elsewhere })).toThrow(/theme file/);
  });

  it("switches between a team theme and a built-in one", () => {
    const d = normalizeDeck({ ...small, theme: theme.id, theme_data: theme });
    const back = applyOps(d, [{ op: "set_deck", theme: "nuit" }]);
    expect(back.theme).toBe("nuit");
    expect(back.theme_data).toBeUndefined();
    const again = applyOps(back, [{ op: "set_deck", theme: theme.id, theme_data: theme }]);
    expect(again.theme_data?.name).toBe("Client A");
    // Other edits keep the theme.
    expect(applyOps(again, [{ op: "set_deck", title: "New" }]).theme_data?.id).toBe(theme.id);
  });
});
