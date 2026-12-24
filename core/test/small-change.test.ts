import { describe, expect, it } from "vitest";
import { whyNotSmall } from "../src/small-change.ts";

const rows = ["Tournage", "Montage", "Musique", "Étalonnage"].map((r, i) => `<tr><td>${r}</td><td class="n">${(i + 1) * 100} €</td></tr>`).join("");
const PAGE = `<!doctype html><html><head><title>Devis</title><style>.n{color:red}</style></head><body><h1>Devis</h1>
<p>Valable jusqu'au 10 janvier. <a href="https://example.com/a">Conditions</a></p><img class="logo" src="/id/media/a.jpg" alt="Affiche">
<table>${rows}</table><ul class="l"><li>Un</li><li>Deux</li><li>Trois</li></ul>
<section id="equipe"><h2>Équipe</h2><p>${"Camille et Nora préparent le tournage. ".repeat(8)}</p></section>
<div id="grille"></div><script>const PRICES = [{ name: "Son", price: 1200 }, { name: "L'image", price: 900 }];
draw(PRICES); // affiche</script></body></html>`;
const page = (...edits: [string, string][]) =>
  whyNotSmall(
    "page",
    PAGE,
    edits.reduce((h, [a, b]) => {
      if (!h.includes(a)) throw new Error(`"${a}" is not in the page`);
      return h.replace(a, b);
    }, PAGE),
  );

describe("what counts as a small change in a page", () => {
  it("lets a word, a price, a date, an image, a link or one line through", () => {
    expect(page()).toBeNull();
    expect(page(["200 €", "250 €"])).toBeNull();
    expect(page(["10 janvier", "15 février"])).toBeNull();
    expect(page(["/id/media/a.jpg", "/id/media/b.jpg"], ['alt="Affiche"', 'alt="Nouvelle affiche"'])).toBeNull();
    expect(page(["https://example.com/a", "https://example.com/b"])).toBeNull();
    expect(page(["<li>Deux</li>", ""])).toBeNull();
    expect(page(["<li>Deux</li>", "<li>Deux</li><li>Deux et demi</li>"])).toBeNull();
    expect(page(["<tr><td>Musique</td>", '<tr><td>Voix</td><td class="n">50 €</td></tr><tr><td>Musique</td>'])).toBeNull();
    // Three places, several words in one of them.
    expect(page(["100 €", "110 €"], ["200 €", "220 €"], ["Valable jusqu'au 10 janvier", "Valable un mois, jusqu'au 10 février"])).toBeNull();
  });

  it("lets a word or a number of the page's own data through, not its code", () => {
    expect(page(["price: 1200", "price: 1350"])).toBeNull();
    expect(page(['"Son"', '"Son et voix"'])).toBeNull();
    expect(page(["L'image", "L'étalonnage"])).toBeNull();
    expect(page(["draw(PRICES)", "draw(PRICES, 2)"])).toBe("code");
    expect(page(["name:", "titre:"])).toBe("code");
    expect(page(['"Son"', '"<img src=x onerror=run()>"'])).toBe("code");
    expect(page(["</body>", "<script>run()</script></body>"])).toBe("code");
    expect(page(["draw(PRICES);", ""])).toBe("code");
  });

  it("asks for everything else, and says why", () => {
    expect(page(["100 €", "1 €"], ["200 €", "2 €"], ["300 €", "3 €"], ["400 €", "4 €"])).toBe("places");
    expect(page([PAGE.match(/<section[\s\S]*<\/section>/)![0], ""])).toBe("removed");
    expect(page([PAGE.match(/<section id="equipe"><h2>Équipe<\/h2><p>([^<]*)/)![1]!, "Camille."])).toBe("removed");
    expect(page(['<div id="grille"></div>', ""])).toBe("removed");
    expect(page(['<img class="logo" src="/id/media/a.jpg" alt="Affiche">', ""])).toBe("removed");
    expect(page(["Deux", "Deux ".repeat(100)])).toBe("text");
    expect(page(["color:red", "color:blue"])).toBe("code");
    expect(page(['class="logo"', 'class="big"'])).toBe("look");
    expect(page(["<li>Deux</li>", '<li>Deux</li><li style="position:fixed">Deux</li>'])).toBe("look");
    expect(page(["<h2>Équipe</h2>", "<h3>Équipe</h3>"])).toBe("look");
    expect(page(["https://example.com/a", "javascript:alert(1)"])).not.toBeNull();
    expect(page(['<img class="logo"', '<img onload="run()" class="logo"'])).toBe("code");
    expect(whyNotSmall("page", PAGE, "<!doctype html><title>Autre</title><p>Rien à voir.</p>".repeat(30))).not.toBeNull();
    expect(whyNotSmall("skill", "a", "b")).toBe("whole");
  });

  it("stays fast on a big page, and gives up on a page that is all new", () => {
    const big = `<html><body>${Array.from({ length: 40_000 }, (_, i) => `<p class="c">Ligne ${i} du catalogue</p>`).join("\n")}</body></html>`;
    // As it arrives from the network: one flat string.
    const sent = (s: string) => JSON.parse(JSON.stringify(s)) as string;
    const two = sent(big.replace("Ligne 3 du", "Ligne trois du").replace("Ligne 39990 du", "Ligne fin du"));
    const all = sent(big.replaceAll("Ligne", "Rang"));
    const t = Date.now();
    expect(whyNotSmall("page", big, two)).toBeNull();
    expect(whyNotSmall("page", big, all)).toBe("whole");
    expect(Date.now() - t).toBeLessThan(4000);
    // Broken HTML never hangs or throws.
    expect(whyNotSmall("page", `<p title="${"<a '".repeat(5000)}`, `<p title="${"<b '".repeat(5000)}`)).not.toBeUndefined();
  });
});

describe("what counts as a small change in a deck", () => {
  const deck = {
    title: "Pitch",
    theme: "clair",
    lang: "fr",
    slides: [
      { id: "intro", layout: "title", title: "Nuit blanche", subtitle: "Dossier" },
      { id: "budget", layout: "bullets", title: "Budget", bullets: ["Tournage : 200 €", "Montage : 300 €", "Musique : 100 €"], notes: "Dire que c'est serré." },
      { id: "photo", layout: "image", image: "https://example.com/a.jpg", caption: "La cour" },
      { id: "libre", layout: "html", html: '<div class="g"><p>Un</p><p>Deux</p></div>' },
    ],
  };
  type Deck = { title: string; theme: string; lang: string; slides: Record<string, unknown>[] };
  const change = (fn: (d: Deck) => void) => {
    const next = structuredClone(deck) as unknown as Deck;
    fn(next);
    return whyNotSmall("deck", JSON.stringify(deck, null, 2), JSON.stringify(next, null, 2));
  };

  it("lets a few words, a line or an image through", () => {
    expect(change((d) => (d.slides[1]!.bullets = ["Tournage : 250 €", "Montage : 300 €", "Musique : 100 €"]))).toBeNull();
    expect(change((d) => (d.slides[1]!.bullets = ["Tournage : 200 €", "Montage : 300 €"]))).toBeNull();
    expect(change((d) => (d.slides[1]!.bullets = ["Tournage : 200 €", "Son : 50 €", "Montage : 300 €", "Musique : 100 €"]))).toBeNull();
    expect(change((d) => (d.slides[2]!.image = "https://example.com/b.jpg"))).toBeNull();
    expect(change((d) => (d.slides[3]!.html = '<div class="g"><p>Un</p><p>Trois</p></div>'))).toBeNull();
    expect(change((d) => ((d.title = "Pitch 2"), (d.slides[0]!.title = "Nuit"), (d.slides[0]!.subtitle = "V2")))).toBeNull();
  });

  it("asks for slides that come, go or move, a new look, a new theme, or many places", () => {
    expect(change((d) => d.slides.pop())).toBe("slide_removed");
    expect(change((d) => d.slides.push({ id: "fin", layout: "section", title: "Merci" }))).toBe("slide_added");
    expect(change((d) => d.slides.reverse())).toBe("slide_order");
    expect(change((d) => (d.theme = "nuit"))).toBe("theme");
    expect(change((d) => (d.slides[1]!.layout = "columns"))).toBe("look");
    expect(change((d) => (d.slides[3]!.html = '<div class="g" style="color:red"><p>Un</p><p>Deux</p></div>'))).toBe("look");
    expect(change((d) => d.slides.forEach((s) => (s.notes = "Nouveau")))).toBe("places");
    expect(change((d) => (d.slides[1]!.notes = "Texte ".repeat(80)))).toBe("text");
    expect(change((d) => (d.slides[2]!.image = "javascript:run()"))).toBe("code");
  });
});
