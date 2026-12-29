import { describe, expect, it } from "vitest";
import { deckReview, mediaOf, pageReview, reviewOf, scriptText, textReview, wordDiff } from "../src/review.ts";

const doc = (lines: string[]) => lines.join("\n");

describe("reviewing a proposal change by change", () => {
  it("marks only the words that change", () => {
    expect(wordDiff("Une installation qui suit le public dans la cour.", "Une installation qui suit le public du parvis jusqu'à la cour.")).toBe(
      "Une installation qui suit le public <del>dans</del> <ins>du parvis jusqu&#39;à</ins> la cour.",
    );
    expect(wordDiff("Montage du 2 au 6 octobre", "Montage du 4 au 6 octobre")).toBe("Montage du <del>2</del> <ins>4</ins> au 6 octobre");
    // One side alone reads exactly as its line, spaces included.
    const [was, now] = ["Du matin au soir, dehors.", "De l'aube à la nuit <ici>."];
    const words = (html: string) => html.replace(/<\/?(ins|del)>/g, "").replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
    expect(words(wordDiff(was, now, "was"))).toBe(was);
    expect(words(wordDiff(was, now, "now"))).toBe(now);
    expect(wordDiff(was, now, "was")).not.toContain("<ins>");
    expect(wordDiff(was, now, "now")).not.toContain("<del>");
  });

  it("splits a long document into numbered changes and folds what did not move", () => {
    const filler = Array.from({ length: 12 }, (_, i) => `Paragraphe de contexte ${i + 1}.`);
    const before = doc(["# Brief", "", ...filler, "", "## Calendrier", "", "Montage du 2 au 6 octobre.", "", "Les répétitions se font de nuit.", "", "## Équipe", "", "Son : à confirmer."]);
    const after = doc(["# Brief", "", ...filler, "", "## Calendrier", "", "Montage du 4 au 6 octobre.", "", "## Équipe", "", "Son : Hugo Petit.", "", "Régie : Sam."]);
    const r = reviewOf("write", before, after);
    expect(r.partial).toBe(true);
    expect(r.changes.map((c) => [c.n, c.type, c.group])).toEqual([
      [1, "mod", "Calendrier"],
      [2, "del", "Calendrier"],
      [3, "mod", "Équipe"],
      [4, "add", "Équipe"],
    ]);
    expect(r.changes[0]!.detail).toBe("« 2 » → « 4 »");
    // The new text alone reads as it will be; the comparison keeps the two sides level.
    expect(r.clean).toContain("Montage du 4 au 6 octobre.");
    expect(r.clean).toContain("Paragraphe de contexte 7.");
    expect(r.clean).not.toMatch(/<ins>|<del>|répétitions/);
    expect(r.body).toContain('<p>Montage du <del>2</del> au 6 octobre.</p>');
    expect(r.body).toContain('<p>Montage du <ins>4</ins> au 6 octobre.</p>');
    expect(r.body).toContain("paragraphes identiques");
    expect(r.body).toContain('id="c-3"');
    // Keep all: the proposal. Keep none: the published text.
    const keys = new Set(r.changes.map((c) => c.key));
    expect(r.merge(keys)).toBe(after);
    expect(r.merge(new Set())).toBe(before);
    // Keep the new date and the new name, refuse the removal and the new line.
    const some = r.merge(new Set([r.changes[0]!.key, r.changes[2]!.key]));
    expect(some).toContain("Montage du 4 au 6 octobre.");
    expect(some).toContain("Les répétitions se font de nuit.");
    expect(some).toContain("Son : Hugo Petit.");
    expect(some).not.toContain("Régie");
  });

  it("reviews a deck slide by slide, and keeps a removed slide when the removal is refused", () => {
    const deck = (slides: object[], title = "Partenaires") => JSON.stringify({ title, theme: "paper", lang: "fr", slides });
    const before = deck([
      { id: "intro", layout: "title", title: "Nuit Blanche" },
      { id: "why", layout: "bullets", title: "Pourquoi", bullets: ["3 000 visiteurs", "Votre logo sur l'affiche"] },
      { id: "budget", layout: "bullets", title: "Budget détaillé", bullets: ["Lumière"] },
      { id: "end", layout: "title", title: "Merci" },
    ]);
    const after = deck([
      { id: "intro", layout: "title", title: "Nuit Blanche" },
      { id: "why", layout: "bullets", title: "Pourquoi", bullets: ["12 000 visiteurs", "Couverture presse", "Votre logo sur l'affiche"] },
      { id: "gifts", layout: "bullets", title: "Contreparties", bullets: ["Places"] },
      { id: "end", layout: "title", title: "Merci" },
    ]);
    const r = deckReview(before, after);
    expect(r.changes.map((c) => [c.key, c.type])).toEqual([
      ["s:why", "mod"],
      ["s:budget", "del"],
      ["s:gifts", "add"],
    ]);
    expect(r.body).toContain("<del>3</del>");
    // The new deck alone: every slide in order, no mark, nothing folded.
    expect([...r.clean.matchAll(/class="t">([^<]+)</g)].map((m) => m[1])).toEqual(["Nuit Blanche", "Pourquoi", "Contreparties", "Merci"]);
    expect(r.clean).not.toMatch(/<ins>|<del>|rv-fold/);
    expect(r.body).toContain("Slide 4 identique");
    const kept = JSON.parse(r.merge(new Set(["s:why", "s:gifts"]))) as { slides: { id: string }[] };
    expect(kept.slides.map((s) => s.id)).toEqual(["intro", "why", "budget", "gifts", "end"]);
    const none = JSON.parse(r.merge(new Set())) as { slides: { id: string; bullets?: string[] }[] };
    expect(none.slides.map((s) => s.id)).toEqual(["intro", "why", "budget", "end"]);
    expect(none.slides[1]!.bullets![0]).toBe("3 000 visiteurs");
  });

  it("shows a page as it is, and a single change is confirmed as a whole", () => {
    const r = pageReview("<h1>Une nuit, mille lumières</h1><p>Programme</p>", "<html><body><h1>La nuit où Paris s'allume</h1><p>Programme</p></body></html>");
    expect(r.partial).toBe(false);
    expect(r.changes).toHaveLength(1);
    expect(r.changes[0]!.label).toBe("Texte modifié");
    expect(r.clean).toContain('sandbox="allow-scripts"');
    expect(r.clean).toContain("La nuit où Paris");
    // The page alone is the page as it will be: no mark and no script of ours in it.
    expect(r.clean).not.toMatch(/dada-|Une nuit/);
    expect(r.body.match(/sandbox="allow-scripts"/g)).toHaveLength(2);
    expect(r.body).toContain("dada-zone");
  });

  it("lets a person keep some zones of a page and drop others", () => {
    const sec = (t: string, ps: string[]) => `<h2>${t}</h2>` + ps.map((x) => `<p>${x}</p>`).join("");
    const A = `<html><body><h1>Note</h1>${sec("Le film", ["Un film de 7 minutes."])}${sec("Calendrier", ["Animatique : janvier.", "Mixage : avril."])}${sec("Diffusion", ["Festivals."])}</body></html>`;
    const B = A.replace("7 minutes", "9 minutes").replace("<p>Mixage : avril.</p>", "").replace("<p>Festivals.</p>", "<p>Festivals.</p><p>Un making-of.</p>");
    const r = pageReview(A, B);
    expect(r.changes.map((c) => [c.key, c.label])).toEqual([["z1", "Le film"], ["z2", "Calendrier"], ["z3", "Diffusion"]]);
    expect(r.partial).toBe(true);
    expect(r.merge(new Set(["z1", "z2", "z3"]))).toBe(B);
    expect(r.merge(new Set())).toBe(A);
    const some = r.merge(new Set(["z1"]));
    expect(some).toContain("9 minutes");
    expect(some).toContain("<p>Mixage : avril.</p>");
    expect(some).not.toContain("making-of");
  });

  it("does not offer a choice when there is only one change", () => {
    const r = textReview("a\nb", "a\nc", { unit: "ligne", units: "lignes", partial: true });
    expect(r.changes).toHaveLength(1);
    expect(r.partial).toBe(false);
  });

  it("finds the changes of a page that draws its text with scripts", () => {
    const page = (plans: string) => `<html><body><nav><button>Lecteur</button></nav><div id="s"></div><script>const P=${plans};let t=0;function go(){document.getElementById("s").textContent=P[t].text}go();</script></body></html>`;
    const A = page(`[{"text":"La maison est seule dans la lande.","img":"bix4_plan_I.jpg"},{"text":"La rue s'allonge, les lampes s'allument.","img":"bix4_plan_II.jpg"}]`);
    const B = page(`[{"text":"La maison est seule dans la lande.","img":"bix4_plan_I.jpg"},{"text":"La maison reste fixe pendant que la ville change autour d'elle.","img":"bix4_plan_II_v2.jpg"}]`);
    expect(scriptText(A)).toEqual(["La maison est seule dans la lande.", "Image : bix4_plan_I.jpg", "La rue s'allonge, les lampes s'allument.", "Image : bix4_plan_II.jpg"]);
    const r = pageReview(A, B);
    expect(r.changes.length).toBeGreaterThan(0);
    expect(r.partial).toBe(false);
    expect(r.about).toContain("Détail des changements");
    expect(r.about).toContain("ville change");
    expect(r.merge(new Set())).toBe(B);
  });

  it("says so when only the code of a page changes", () => {
    const r = pageReview("<html><body><p>Programme</p><script>var a=1</script></body></html>", "<html><body><p>Programme</p><script>var a=2</script></body></html>");
    expect(r.changes.map((c) => c.label)).toEqual(["Code de la page"]);
    expect(r.about).toContain("Le texte ne change pas");
    expect(r.body.match(/sandbox="allow-scripts"/g)).toHaveLength(2);
  });

  it("shows changed pictures as thumbnails, above the two pages", () => {
    const page = (o: string) => `<html><body><div id="s"></div><script>const U=(function(){var B="https://dada.example/id/media/med_",o=${o},r={};for(var k in o)r[k]=B+o[k][0]+"/"+o[k][1];return r})();</script></body></html>`;
    const A = page(`{"A":["${"a".repeat(32)}","plan_A.jpg"],"B":["${"b".repeat(32)}","plan_B.jpg"]}`);
    const B = page(`{"A":["${"a".repeat(32)}","plan_A.jpg"],"C":["${"c".repeat(32)}","plan_C.mp4"]}`);
    expect(mediaOf(A)).toEqual([
      { name: "plan_A.jpg", url: `/id/media/med_${"a".repeat(32)}/plan_A.jpg` },
      { name: "plan_B.jpg", url: `/id/media/med_${"b".repeat(32)}/plan_B.jpg` },
    ]);
    const r = pageReview(A, B);
    expect(r.changes.map((c) => c.label)).toContain("Images et vidéos");
    expect(r.about).toContain(`<img src="/id/media/med_${"b".repeat(32)}/plan_B.jpg"`);
    expect(r.about).toContain(`<video src="/id/media/med_${"c".repeat(32)}/plan_C.mp4"`);
    expect(r.about).not.toContain("plan_A.jpg");
  });

  it("shows a swapped picture in a plain page", () => {
    const r = pageReview('<html><body><h1>Affiche</h1><img src="https://cdn.example/a.jpg"></body></html>', '<html><body><h1>Affiche</h1><img src="https://cdn.example/b.jpg"></body></html>');
    expect(r.partial).toBe(false);
    expect(r.about).toContain('class="rv-media-it add"');
    expect(r.about).toContain('class="rv-media-it del"');
  });
});
