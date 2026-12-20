/**
 * The example deck: what an agent would send to create_deck.
 * Run `npm run example` to write examples/demo.json and examples/demo.html.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { renderDeck, normalizeDeck, type DeckInput } from "../src/index.js";

const svg = (body: string, bg: string) =>
  "data:image/svg+xml;utf8," +
  encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 900" preserveAspectRatio="xMidYMid slice"><rect width="800" height="900" fill="${bg}"/>${body}</svg>`);

// Two abstract collages, drawn inline so the page needs nothing from the web.
const collageA = svg(
  `<circle cx="560" cy="260" r="230" fill="#2E6FD8"/><rect x="90" y="430" width="420" height="300" fill="#191919" transform="rotate(-7 300 580)"/><rect x="430" y="560" width="250" height="250" fill="#FFFFFF" stroke="#191919" stroke-width="10"/><circle cx="190" cy="210" r="70" fill="none" stroke="#191919" stroke-width="10"/><path d="M60 820 L740 700" stroke="#2E6FD8" stroke-width="18"/>`,
  "#F1F1EF",
);
const collageB = svg(
  `<rect x="0" y="0" width="800" height="900" fill="#191919"/><circle cx="400" cy="450" r="300" fill="#2E6FD8"/><rect x="140" y="380" width="520" height="140" fill="#FFFFFF" transform="rotate(12 400 450)"/><circle cx="640" cy="170" r="60" fill="#FFFFFF"/>`,
  "#191919",
);

export const demo: DeckInput = {
  title: "Dada Deck",
  theme: "clair",
  lang: "fr",
  author: "Fait avec un agent · Dada Page",
  slides: [
    {
      id: "ouverture",
      layout: "title",
      kicker: "Dada Page · brique 2",
      title: "Des slides que l'agent écrit, et que l'équipe présente.",
      subtitle: "Un deck est une page. On le lit, on le commente, on le présente en plein écran.",
      notes: "Ouvrir sur la promesse : l'agent fait le premier jet, l'équipe garde la main.",
    },
    {
      id: "probleme",
      layout: "bullets",
      kicker: "Le constat",
      title: "Aujourd'hui, un deck fait par une IA reste coincé dans le chat.",
      bullets: [
        "On copie-colle dans un autre outil, et la mise en page casse.",
        "Les retours arrivent par mail, **loin des slides**.",
        "Chaque correction repart de zéro dans une nouvelle conversation.",
      ],
      notes: "Trois douleurs simples. Ne pas s'attarder.",
    },
    {
      id: "chapitre-1",
      layout: "section",
      kicker: "Chapitre 1",
      title: "Comment ça marche",
    },
    {
      id: "trois-temps",
      layout: "columns",
      kicker: "En trois temps",
      title: "L'agent écrit, l'équipe commente, l'agent corrige.",
      columns: [
        {
          heading: "1. Créer",
          body: "Dans Claude ou ChatGPT, on demande un deck. L'agent l'envoie à Dada Page et le montre dans le chat.",
        },
        {
          heading: "2. Commenter",
          body: "On ouvre le lien. Toutes les slides sont à la suite : on clique sur un titre, une image, et on laisse un mot.",
        },
        {
          heading: "3. Corriger",
          body: "L'agent lit les commentaires, change seulement les slides concernées et publie une nouvelle version.",
        },
      ],
    },
    {
      id: "image-texte",
      layout: "image_text",
      kicker: "Mise en page",
      title: "Neuf mises en page, quatre thèmes.",
      body: "Titre, chapitre, liste, colonnes, citation, chiffre, image plein cadre, image et texte, et une slide libre en HTML.\n\nLe texte trop long se réduit tout seul pour tenir dans la slide.",
      image: collageA,
      image_alt: "Collage de formes rouges et noires",
      image_side: "right",
    },
    {
      id: "chiffre",
      layout: "stat",
      title: "Pour présenter",
      value: "1 clic",
      label: "Plein écran, flèches du clavier, notes de l'orateur avec la touche N.",
      notes: "Montrer en direct : bouton Présenter, puis flèches, puis N.",
    },
    {
      id: "citation",
      layout: "quote",
      quote: "Le premier jet vient de l'agent. La décision reste à l'équipe.",
      author: "Principe de Dada Page",
    },
    {
      id: "image-pleine",
      layout: "image",
      kicker: "Image plein cadre",
      title: "Une image, une idée.",
      image: collageB,
      image_alt: "Grand disque rouge sur fond noir",
    },
    {
      id: "libre",
      layout: "html",
      html: `<div style="position:absolute;inset:0;display:grid;grid-template-columns:repeat(3,1fr);gap:2cqw;padding:7cqw">
<div style="background:var(--accent);display:flex;align-items:flex-end;padding:2cqw;font:700 3cqw/1 var(--display);color:var(--accent-ink)">Dada</div>
<div style="background:var(--ink);display:flex;align-items:flex-end;padding:2cqw;font:700 3cqw/1 var(--display);color:var(--bg)">Deck</div>
<div style="border:1px solid var(--line);border-radius:.6cqw;display:flex;align-items:flex-end;padding:2cqw;font:500 1.6cqw/1.3 var(--text)">Slide libre : l'agent peut dessiner ce qu'il veut en HTML.</div>
</div>`,
    },
    {
      id: "fin",
      layout: "section",
      kicker: "Et ensuite",
      title: "Merci. À vos commentaires.",
      subtitle: "Cliquez sur une slide pour laisser un retour : l'agent le lira.",
    },
  ],
};

const here = path.dirname(fileURLToPath(import.meta.url));
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  fs.writeFileSync(path.join(here, "demo.json"), JSON.stringify(normalizeDeck(demo), null, 2) + "\n");
  fs.writeFileSync(path.join(here, "demo.html"), renderDeck(demo));
  console.log("Wrote examples/demo.json and examples/demo.html");
}
